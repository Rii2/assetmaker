// 動画の声・表情・衣装の通し（docs/assetmaker/pro-ui-spec.md §11）。Edge を CDP で動かす・Node だけで動く。
//
//   node scripts/e2e-pro-scene-voice.mjs --url http://127.0.0.1:5199/ --out-dir C:\\tmp\\out [--steps A,B]
//
// 手順は A〜D と H〜K が続き物（前の手順の作品を使う）。--steps で途中だけを流す時は、サンプルから始める。O〜U は境目（1 つずつ別）。
// V・W・X・AA・AB・AC は、台本からカットを作る所から始まる（声の重なり・話す人・作り直しと名前・NA と SE とカメラ・後から足す人・人を消す）。
// 狙いの操作は本物のマウスとキー（Input.*）で行い、__am は用意と、結果を読むのにだけ使う。
// 声のエンジンは中の偽のサーバ（声は tests/voice-synth.ts で鳴らす）。マイクは Edge の偽のマイク（用意した WAV を流す）。本物の AI サーバとマイクは使わない。
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttp } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LANDING } from './nav.mjs';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5199/', out: join(process.cwd(), 'tests', 'out', 'e2e-pro-scene-voice'), steps: null };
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });

// ---- 声の素材 -------------------------------------------------------------------------------
const { say, SPEAKERS } = await import(new URL('../tests/voice-synth.ts', import.meta.url).href);
/** サンプルのセリフの読み（音素の並び）。 */
const READ = {
  'はじめての動画': 'h a j i m e t e n o d o o g a',
  'やあ、ここが新しいスタジオだよ。': 'y a a pau k o k o g a a t a r a sh i i s u t a j i o d a y o',
  'すごい！もう動いてるね。': 's u g o i pau m o o u g o i t e r u n e',
  'つぎはきみのキャラで作ってみて。': 'ts u g i w a k i m i n o ky a r a d e ts u k u cl t e m i t e',
};
const LONG_OF = (p) => (/^[aiueo]$/.test(p) ? 0.14 : p === 'pau' ? 0.24 : p === 'N' ? 0.1 : p === 'cl' ? 0.09 : 0.06);
const phonesOf = (text) => (READ[text] ?? 'a i u e o').split(' ').map((p) => [p, LONG_OF(p)]);
const voice = (text, o = {}) => say(phonesOf(text).map(([p, d]) => [p, d / (o.speed ?? 1)]), SPEAKERS[o.who ?? 0], { rate: 24000, seed: o.seed ?? 1, lead: o.lead ?? 0.15 });
/** 16 bit・1 本の WAV。 */
function wav(pcm, rate) {
  const b = Buffer.alloc(44 + pcm.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + pcm.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(pcm.length * 2, 40);
  for (let i = 0; i < pcm.length; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, pcm[i])) * 32767), 44 + i * 2);
  return b;
}
const file = (name, buf) => { const p = join(FIX, name); writeFileSync(p, buf); return p; };
/** 何本かの声を、間をあけて 1 本につなぐ。間の長さは 1 本ずつ決める。 */
function joined(list, gaps, rate = 24000) {
  const quiet = (sec) => new Float32Array(Math.round(sec * rate)); const parts = [quiet(0.6)];
  list.forEach((x, i) => { parts.push(x.pcm, quiet(gaps[i] ?? 0.6)); });
  const out = new Float32Array(parts.reduce((n, x) => n + x.length, 0)); let at = 0;
  for (const x of parts) { out.set(x, at); at += x.length; }
  for (let i = 0; i < out.length; i++) out[i] += (Math.sin(i * 12.9898) * 43758.5453 % 1) * 0.0003; // 部屋の音
  return out;
}

// ---- 偽の AI サーバ ---------------------------------------------------------------------------
/** timed = 時刻つきの音素を返す・wait = 返すまでの待ち（ミリ秒）・on = エンジンがいる。 */
const srv = { timed: true, wait: 0, on: true, calls: { speakers: 0, voice: 0, reading: 0 } };
const aiPort = await freePort();
const ai = createHttp(async (req, res) => {
  const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Private-Network': 'true', 'Content-Type': 'application/json' };
  const send = (code, body) => { res.writeHead(code, headers); res.end(JSON.stringify(body)); };
  if (req.method === 'OPTIONS') { res.writeHead(204, headers); res.end(); return; }
  let body = ''; for await (const c of req) body += c;
  const q = body ? JSON.parse(body) : {}; const path = req.url.split('?')[0];
  if (srv.wait) await sleep(srv.wait);
  if (!path.startsWith('/api/voice')) { send(200, {}); return; }
  if (!srv.on) { send(503, { error: { code: 'engine_missing', message: '声のエンジンが見つかりません' } }); return; }
  if (path === '/api/voice/speakers') { srv.calls.speakers++; send(200, { speakers: [{ name: 'ためしの声', styles: [{ id: 0, name: 'ふつう' }, { id: 1, name: '高い声' }] }] }); return; }
  if (path === '/api/voice/reading') { srv.calls.reading++; send(200, { phones: phonesOf(q.text).map(([p]) => ({ p })) }); return; }
  if (path === '/api/voice') {
    srv.calls.voice++;
    const r = voice(q.text, { who: q.speaker === 1 ? 1 : 0, speed: q.speed });
    send(200, { duration: r.duration, mouth: [{ t: 0, tag: 'closed' }, { t: 0.2, tag: 'open' }], wav: wav(r.pcm, r.rate).toString('base64'), phones: r.phones.map((x) => (srv.timed ? x : { p: x.p, t: 0, d: 0 })), timed: srv.timed });
    return;
  }
  send(404, { error: { code: 'not_found', message: 'ありません' } });
});
await new Promise((r) => ai.listen(aiPort, '127.0.0.1', r));
const AI_URL = `http://127.0.0.1:${aiPort}`;

// ---- ブラウザ -------------------------------------------------------------------------------
// 偽のマイク: 1.5 秒の静けさ → 声（あいうえお 2 回・約 1.8 秒）→ 1.5 秒の静けさ、のくり返し
const micSaid = say(['a', 'i', 'u', 'e', 'o', 'a', 'i', 'u', 'e', 'o'].map((p) => [p, 0.18]), SPEAKERS[1], { rate: 48000, lead: 0 });
const micWav = file('mic.wav', wav(joined([micSaid], [1.5], 48000).map((v) => v), 48000));
const port = await freePort();
const profile = mkdtempSync(join(tmpdir(), 'e2e-edge-'));
const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-component-update', '--disable-background-networking', '--no-default-browser-check', '--disable-extensions', '--window-size=1440,900', '--mute-audio', '--disable-accelerated-2d-canvas',
  '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${micWav}`, 'about:blank'], { stdio: 'ignore', windowsHide: true });
let ws = null;
const consoleErrors = [];
const results = [];
let failed = 0;
async function cleanup() {
  try { ws?.close(); } catch { /* ignore */ }
  if (edge.pid) spawnSync('taskkill', ['/PID', String(edge.pid), '/T', '/F'], { stdio: 'ignore' });
  ai.closeAllConnections?.(); ai.close();
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* ignore */ }
}
let id = 0;
const pending = new Map();
const waiters = [];
/** 次に開くファイル選びの窓へ渡すファイル（null = 選ばずに閉じる）。 */
let nextFiles = null;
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
    if (m.method === 'Page.javascriptDialogOpening') { send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); return; }
    if (m.method === 'Page.fileChooserOpened') { const f = nextFiles; nextFiles = null; if (f) send('DOM.setFileInputFiles', { files: f, backendNodeId: m.params.backendNodeId }).catch((x) => console.log('ファイルを渡せません', x.message)); }
    if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'assert')) consoleErrors.push('console: ' + m.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '));
    else if (m.method === 'Runtime.exceptionThrown') consoleErrors.push('exception: ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
    else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/beforeunload/.test(m.params.entry.text)) consoleErrors.push(`log: ${m.params.entry.text} ${m.params.entry.url ?? ''}`);
    for (const w of [...waiters]) if (w.method === m.method) { waiters.splice(waiters.indexOf(w), 1); w.res(m.params); }
  };
  for (const d of ['Page', 'Runtime', 'Log', 'DOM', 'Network']) await send(`${d}.enable`);
  await send('Browser.setDownloadBehavior', { behavior: 'deny' }); // 利用者のダウンロードの置き場に、物を出さない
  await send('Page.addScriptToEvaluateOnNewDocument', { source: LANDING });
  await send('Page.setInterceptFileChooserDialog', { enabled: true }); await allow('granted');
  // 接続先は偽のサーバ。ダウンロード（a.click）を拾う。開いたマイクを覚える（放したかを見る）
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('assetmaker.aiUrl', ${JSON.stringify(AI_URL)}); } catch {}
    window.__dl = null; const oc = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download) { const n = this.download; fetch(this.href).then((r) => r.arrayBuffer()).then((b) => { let s = ''; const u = new Uint8Array(b); for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); window.__dl = { name: n, b64: btoa(s) }; }); return; } return oc.call(this); };
    window.__mics = []; const md = navigator.mediaDevices; if (md) { const gum = md.getUserMedia.bind(md); md.getUserMedia = async (c) => { const s = await gum(c); if (s.getAudioTracks().length) window.__mics.push(s.getAudioTracks()[0]); return s; }; }` });
}
/** マイクを使う許し（granted / denied）。 */
const allow = (setting) => send('Browser.setPermission', { origin: new URL(opt.url).origin, permission: { name: 'microphone' }, setting });
async function setSize(w, h, dark = false) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
}
async function open({ keep = false } = {}) {
  await send('Page.navigate', { url: 'about:blank' });
  await sleep(200);
  const l = once('Page.loadEventFired');
  await send('Page.navigate', { url: opt.url });
  await Promise.race([l, sleep(20000)]); await waitFor(`location.protocol.startsWith('http') && document.readyState === 'complete'`, 20000, '画面が開く');
  if (keep) { await sleep(600); return; }
  await ev(`localStorage.clear(); ["work", "rig", "scene"].forEach((n) => indexedDB.deleteDatabase("assetmaker." + n)); localStorage.setItem('assetmaker.aiUrl', ${JSON.stringify(AI_URL)}); 0`);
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
    await sleep(80);
  }
  throw new Error(`タイムアウト（${ms / 1000}s）: ${what}`);
}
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
  try { await fn(); } catch (e) { check('手順が最後まで進む', false, e.message); try { await shot(`${letter}-error`); } catch { /* ignore */ } }
  results.push({ letter, title, ok: failed === before });
}

// ---- 本物の入力 -------------------------------------------------------------------------------
const J = JSON.stringify;
/** 見える所まで送ってから、真ん中を返す。隠れている・上に何かが載っている時は投げる（押した事にしない）。off = 押せない物でもよい（乗せるだけの時）。 */
async function spot(find, what, { off = false } = {}) {
  await ev(`(() => { const e = (${find}); if (e) e.scrollIntoView({ block: 'nearest', inline: 'nearest' }); })()`);
  await sleep(60);
  const r = await ev(`(() => { const e = (${find}); if (!e) return 'ありません'; const r = e.getBoundingClientRect(); if (!r.width || !r.height) return '見えません'; const x = r.left + r.width / 2, y = r.top + r.height / 2; const t = document.elementFromPoint(x, y); if (!t || !(e === t || e.contains(t) || t.contains(e) && t.tagName === 'LABEL')) return '上に ' + (t ? t.tagName + '.' + t.className : '何も無い') + ' が載っています'; if (e.disabled && !${off}) return '押せません（disabled）'; return { x, y, w: r.width, h: r.height, l: r.left, t: r.top }; })()`);
  if (typeof r === 'string') throw new Error(`${what}: ${r}`);
  return r;
}
const byText = (scope, t) => `[...document.querySelectorAll(${J(scope)})].find((x) => x.getClientRects().length && x.textContent.replace(/\\s+/g, ' ').trim() === ${J(t)})`;
const q1 = (sel, i = 0) => `document.querySelectorAll(${J(sel)})[${i}]`;
const mouse = (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !extra.buttons ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1, ...extra });
async function hit(find, what) {
  const s = await spot(find, what);
  await mouse('mouseMoved', s.x, s.y); await mouse('mousePressed', s.x, s.y); await mouse('mouseReleased', s.x, s.y);
  await sleep(90);
}
const push = (text, scope = '#scene-panel button') => hit(byText(scope, text), `「${text}」`);
const press = async (key, code, vk, { ctrl = false, shift = false, alt = false, text } = {}) => {
  const modifiers = (alt ? 1 : 0) | (ctrl ? 2 : 0) | (shift ? 8 : 0);
  await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers, ...(text ? { text } : {}) });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers });
  await sleep(60);
};
const KEY = { enter: () => press('Enter', 'Enter', 13, { text: '\r' }), esc: () => press('Escape', 'Escape', 27), tab: (shift = false) => press('Tab', 'Tab', 9, { shift }), down: (alt = false) => press('ArrowDown', 'ArrowDown', 40, { alt }), right: () => press('ArrowRight', 'ArrowRight', 39), left: () => press('ArrowLeft', 'ArrowLeft', 37), space: () => press(' ', 'Space', 32, { text: ' ' }), undo: () => press('z', 'KeyZ', 90, { ctrl: true }), redo: () => press('y', 'KeyY', 89, { ctrl: true }), save: () => press('s', 'KeyS', 83, { ctrl: true }) };
const downloaded = async (ms = 30000) => { await waitFor(`window.__dl !== null`, ms, 'ダウンロード'); const d = await ev(`window.__dl`); await ev(`window.__dl = null; true`); return { name: d.name, buf: Buffer.from(d.b64, 'base64') }; };

// ---- この画面の道具 ---------------------------------------------------------------------------
const S = 'window.__am.scene.debug';
const sx = (expr) => ev(`(async () => { const d = ${S}; const st = d.store; const p = st.project; return (${expr}); })()`);
const idle = () => waitFor(`!window.__am.scene.isBusy()`, 60000, '仕事が終わる');
const openStep = async (n) => { await ev(`${S}.store.setView({ step: ${n} }); true`); await sleep(200); };
/** サンプルを入れた 11 を開く。 */
async function sample() {
  await open();
  await press('-', 'Minus', 189, { alt: true });
  await waitFor(`document.getElementById('app').dataset.ws === 'scene' && !!window.__am.scene`, 15000, '11 が開く');
  await push('サンプルで試す', '.sg-empty button');
  await waitFor(`${S}.store.project.cuts.length === 3`, 15000, 'サンプル');
  await sleep(500);
}
/** 前の手順の作品を使う手順の用意（その手順だけを流す時は、ここでサンプルを開く）。 */
const need = async () => { if (!(await ev(`!!window.__am?.scene && ${S}.store.project.cuts.length === 3`))) await sample(); };
/** セリフ（全部のカットを通した番号）。 */
const line = (n) => sx(`(() => { const l = p.cuts.flatMap((c) => c.lines)[${n}]; const s = p.sounds.find((x) => x.id === l.soundId); return { id: l.id, text: l.text, start: l.start, duration: l.duration, hand: !!l.mouthByHand, mouth: l.mouth, sound: s ? { name: s.name, mime: s.mime, duration: s.duration, size: s.bytes.length, voice: s.voice ?? null } : null }; })()`);
const shapes = (m) => [...new Set(m.map((k) => k.shape).filter((x) => x && x !== 'n'))].sort().join('');
/** 作品の中身の印（元に戻ったかを見る。同じ中身なら同じ字）。 */
const mark = () => sx(`JSON.stringify(p, (k, v) => (v instanceof Uint8Array ? 'b' + v.length : k === 'character' ? undefined : v))`);
const pickCut = async (i) => { await sx(`(st.setView({ cutId: p.cuts[${i}].id, frame: p.cuts.slice(0, ${i}).reduce((n, c) => n + Math.round(c.duration * p.fps), 0), pick: { kind: 'cut' } }), 1)`); await sleep(200); };
const card = (i) => `document.querySelectorAll('#scene-panel .se-line')[${i}]`;
const note = () => ev(`document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent`);
/** 「…」から選ぶ。 */
async function menu(find, item, what) { await hit(find, what); await push(item, '.ra-menu button'); }

/** 時刻（全体のコマ）の絵を小さく描いて覚える・2 つの絵の違う画素の数。描き方はプレビューと同じ。as = 作品を少し変えて描く（比べる相手）。 */
const snap = (name, frame, as = 'p') => ev(`(() => { const d = ${S}; const p0 = d.store.project; const p = ((p) => (${as}))(p0); const c = document.createElement('canvas'); c.width = 540; c.height = 960; const g = c.getContext('2d', { willReadFrequently: true }); d.stage.painter.paintFrame(g, 540, 960, p, ${frame}, {}); (window.__pics ??= {})[${J(name)}] = g.getImageData(0, 0, 540, 960).data; return true; })()`);
const apart = (a, b) => ev(`(() => { const x = window.__pics[${J(a)}], y = window.__pics[${J(b)}]; let n = 0; for (let i = 0; i < x.length; i += 4) if (Math.abs(x[i] - y[i]) + Math.abs(x[i + 1] - y[i + 1]) + Math.abs(x[i + 2] - y[i + 2]) > 30) n++; return n; })()`);
const how = () => ev(`[...document.querySelectorAll('#scene-panel .se-note')].map((x) => x.textContent).find((t) => /口です|読みどおり|合わせました|作りました/.test(t)) ?? null`);
/** 用意した読みの母音の真ん中の時刻で、口の形が合っている割合。 */
function fit(mouth, phones) {
  const at = (t) => mouth.filter((k) => k.t <= t + 1e-6).at(-1); const v = phones.filter((x) => /^[aiueo]$/.test(x.p));
  return v.filter((x) => at(x.t + x.d / 2)?.shape === x.p).length / v.length;
}
/** 切り替え（名前の右のつまみを押す）。 */
const flip = (t, scope = '#scene-panel') => hit(`[...document.querySelectorAll(${J(`${scope} .switch`)})].find((x) => x.checkVisibility() && x.textContent.includes(${J(t)}))?.querySelector('.track')`, t);
const voiced = (n) => waitFor(`(() => { const p = ${S}.store.project; return !!p.cuts.flatMap((c) => c.lines)[${n}].soundId && !window.__am.scene.isBusy(); })()`, 60000, `セリフ ${n} に声が付く`);
const cursor = (n) => sx(`(st.setView({ frame: ${n} }), 1)`).then(() => sleep(200));
const dialogText = () => ev(`document.querySelector('dialog.rig-confirm[open]')?.textContent ?? null`);

// ---- 「録音した声をまとめて…」の窓 --------------------------------------------------------------
const rowsNow = () => ev(`[...document.querySelectorAll('.sv-bulk .sv-row:not(.sv-headrow)')].map((r) => ({ who: r.querySelector('.sv-who').textContent, text: r.querySelector('.sv-text').textContent, file: r.querySelector('select').selectedOptions[0].textContent, why: r.querySelector('.sv-why').textContent, len: r.querySelector('.sv-len').textContent }))`);
const inBulk = (t) => push(t, '.sv-bulk button');
const row = (i) => `document.querySelectorAll('.sv-bulk .sv-row:not(.sv-headrow)')[${i}]`;
const openBulk = async () => { await openStep(4); await push('録音した声をまとめて…'); await waitFor(`!!document.querySelector('dialog.sv-bulk[open]')`, 5000, '窓が開く'); };
const bulkIdle = () => waitFor(`!document.querySelector('.sv-bulk .sv-busy:not([hidden])')`, 60000, '読み終わる');
async function give(paths) { nextFiles = paths; await hit(`[...document.querySelectorAll('.sv-bulk .sv-src .btn')].find((b) => /^ファイルを(選ぶ|足す)…$/.test(b.textContent))`, 'ファイルを選ぶ…'); await sleep(250); await bulkIdle(); await sleep(120); }
const bulkSum = () => ev(`document.querySelector('.sv-bulk .sv-sum .se-note').textContent`);
const goText = () => ev(`document.querySelector('.sv-bulk .dialog-foot .btn-primary').textContent`);
/** 表の中の選び: 押して並びを出し、矢印と Enter で選ぶ。 */
async function choose(i, label) {
  const sel = `${row(i)}.querySelector('select')`;
  await hit(sel, `${i + 1} 行目の音`); await sleep(150);
  const at = await ev(`(() => { const o = [...${sel}.options]; return { from: ${sel}.selectedIndex, to: o.findIndex((x) => x.textContent === ${J(label)}) }; })()`);
  if (at.to < 0) throw new Error(`${label} が並びにありません`);
  for (let n = Math.abs(at.to - at.from); n > 0; n--) await press(at.to > at.from ? 'ArrowDown' : 'ArrowUp', at.to > at.from ? 'ArrowDown' : 'ArrowUp', at.to > at.from ? 40 : 38);
  await KEY.enter(); await sleep(150);
}

// ---- 表情・衣装 --------------------------------------------------------------------------------
const actor = () => sx(`(() => { const a = p.cuts[1].items.find((x) => x.name === 'アキ'); return { id: a.id, faces: a.faces ?? [], keys: a.skinKeys ?? [], skin: a.skinId ?? null }; })()`);
const pick = () => sx(`st.view.pick`);
/** 名前の付いたつまみ（.field の中の range）。 */
const slider = (label, scope = '#scene-panel') => `[...document.querySelectorAll(${J(`${scope} input[type=range]`)})].find((i) => i.checkVisibility() && i.labels[0]?.querySelector('span')?.firstChild?.textContent === ${J(label)})`;
/** 数の欄（「続ける」など、名前の右の欄）。 */
const numberBox = (label) => `[...document.querySelectorAll('#scene-panel input.se-num')].find((x) => x.checkVisibility() && x.getAttribute('aria-label') === ${J(label)})`;
async function type(find, text, what) { await hit(find, what); await press('a', 'KeyA', 65, { ctrl: true }); await send('Input.insertText', { text }); await KEY.enter(); await sleep(150); }

/** 欄の中の、はみ出し・切れた字・小さすぎる押し所・重なり。前から在る折りたたみ（.se-fold）の見出しの高さは見ない。 */
const audit = (scope) => ev(`(() => {
  const root = document.querySelector(${J(scope)}); if (!root) return ['欄がありません']; const R = root.getBoundingClientRect(); const bad = [];
  const say = (e) => (e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/\\s+/).join('.') : e.tagName.toLowerCase()) + '「' + (e.getAttribute('aria-label') ?? e.textContent ?? '').trim().replace(/\\s+/g, ' ').slice(0, 14) + '」';
  const all = [...root.querySelectorAll('*')].filter((e) => !e.closest('.help-pop, [role=tooltip], svg, option, .se-motions') && e.checkVisibility() && e.getClientRects().length);
  const box = (e) => e.getBoundingClientRect(); const clipped = (e) => { for (let p = e.parentElement; p && p !== root; p = p.parentElement) { const o = getComputedStyle(p); if (/auto|scroll/.test(o.overflowY)) { const a = box(p), b = box(e); if (b.bottom < a.top + 1 || b.top > a.bottom - 1) return true; } } return false; };
  for (const e of all) { const r = box(e); if (r.width && !clipped(e) && (r.right > R.right + .5 || r.left < R.left - .5)) bad.push('はみ出し ' + say(e)); }
  for (const e of [root, ...all]) if (/\\bsv-/.test(e.className) && /auto|scroll/.test(getComputedStyle(e).overflowX) && e.scrollWidth > e.clientWidth) bad.push('横に送れる箱 ' + say(e) + ' ' + e.scrollWidth + '>' + e.clientWidth);
  // ボタンの字は中の span で見る（吹き出し ::after がボタンの幅に数えられるため）。途中で切れてよい物（ファイルの名前・セリフの文・表情の名前）は見ない
  for (const e of all.filter((e) => e.matches('.btn .se-ell, .btn:not(:has(.se-ell)):not([data-tip]), .seg button, .switch-text, .se-h, .label-text, .se-chiplab, .sv-who, .sv-why, .sv-len, .sv-time, .dialog-head h2, .se-item .se-sub'))) if (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline') bad.push('切れた字 ' + say(e) + ' ' + e.scrollWidth + '>' + e.clientWidth);
  const hot = all.filter((e) => e.matches('button:not(.help), select, textarea, summary, input:not([type=checkbox]):not([hidden])') && !e.matches('.se-fold:not(.sv-fold) > summary') && !clipped(e));
  const area = (e) => { const r = box(e), b = getComputedStyle(e, '::before'); const g = b.content !== 'none' && b.position === 'absolute' ? Math.max(0, -parseFloat(b.top) || 0) : 0; return { w: r.width + g * 2, h: (e.type === 'range' ? Math.max(r.height, 24) : r.height + g * 2) }; };
  for (const e of hot) { const a = area(e); if (a.w < 23.9 || a.h < 23.9) bad.push('小さい ' + say(e) + ' ' + a.w.toFixed(0) + '×' + a.h.toFixed(0)); }
  for (const e of hot) if (e.closest('.sv-cues, .sv-mic, .sv-bulk') && e.tagName === 'BUTTON' && !/[ぁ-んァ-ヶ一-龠]/.test(e.textContent) && !(e.getAttribute('aria-label') && e.dataset.tip)) bad.push('絵だけのボタンに名前か吹き出しが無い ' + say(e));
  for (let i = 0; i < hot.length; i++) for (let j = i + 1; j < hot.length; j++) { const a = box(hot[i]), b = box(hot[j]); if (hot[i].contains(hot[j]) || hot[j].contains(hot[i])) continue; if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) bad.push('重なり ' + say(hot[i]) + ' と ' + say(hot[j])); }
  return [...new Set(bad)];
})()`);

/** 絵だけのボタンに乗せた時の吹き出し: 文と、箱の外へ切れずに全部見えているか（::after の箱は、使われた値から求める）。 */
async function tip(find, what) {
  const r = await spot(find, what, { off: true }); await mouse('mouseMoved', r.x, r.y); await sleep(700);
  return ev(`(() => { const e = (${find}); const s = getComputedStyle(e, '::after'); const b = e.getBoundingClientRect(); const m = new DOMMatrix(s.transform); const n = (v) => parseFloat(v) || 0;
    const pad = s.boxSizing === 'border-box' ? [0, 0] : [n(s.paddingLeft) + n(s.paddingRight), n(s.paddingTop) + n(s.paddingBottom)]; const l = b.left + e.clientLeft + n(s.left) + m.e, t = b.top + e.clientTop + n(s.top) + m.f, w = n(s.width) + pad[0], h = n(s.height) + pad[1];
    let cut = l < 0 || t < 0 || l + w > innerWidth || t + h > innerHeight; for (let p = e.parentElement; p; p = p.parentElement) { if (getComputedStyle(p).overflowY === 'visible') continue; const a = p.getBoundingClientRect(); if (l < a.left - .5 || t < a.top - .5 || l + w > a.right + .5 || t + h > a.bottom + .5) cut = true; }
    return { text: e.dataset.tip ?? '', shown: s.display !== 'none' && n(s.opacity) > .9, cut, over: l < b.right - 1 && l + w > b.left + 1 && t < b.bottom - 1 && t + h > b.top + 1, box: [l, t, w, h].map(Math.round) }; })()`);
}
const tipOk = (x, text) => x.text === text && x.shown && !x.cut && !x.over;

async function main() {
  await connect();
  await setSize(1440, 900);

  await step('A', '声を作る: 時刻つきの音素 → あいうえおの形・1 手', async () => {
    await sample(); await pickCut(1); await openStep(4);
    await hit(`${card(0)}.querySelector('.se-when')`, 'セリフの時刻');
    check('声の無いセリフの口は、文の長さから', (await how()) === '声がまだ無いので、文の長さに合わせた口です' && shapes((await line(1)).mouth).length >= 3, `${await how()}・形 ${shapes((await line(1)).mouth)}`);
    const before = await mark();
    await hit(`${card(0)}.querySelector('.btn')`, '声を作る'); await voiced(1); await sleep(150);
    const l = await line(1); const r = voice(l.text);
    check('口に 3 種類以上の形・母音の真ん中で形が合う', shapes(l.mouth).length >= 3 && fit(l.mouth, r.phones) >= 0.9, `形 ${shapes(l.mouth)}・合う割合 ${(fit(l.mouth, r.phones) * 100).toFixed(0)}%・口 ${l.mouth.length} 個・声 ${l.sound.duration.toFixed(2)} 秒`);
    check('口の作り方が 1 行で出る', (await how()) === '声のエンジンの読みどおり', await how());
    // 絵: 口をずっと閉じた作品と比べる。「あ」の間は違い、間（ま）の間は同じ
    const f0 = await sx(`p.cuts[0].duration * p.fps`); const o = r.phones.find((x) => x.p === 'a'); const pau = r.phones.find((x) => x.p === 'pau');
    const shut = `({ ...p, cuts: p.cuts.map((c) => ({ ...c, lines: c.lines.map((l) => ({ ...l, mouth: [{ t: 0, tag: 'closed', shape: 'n', level: 0 }] })) })) })`;
    const seen = []; for (const x of [o, pau]) { const f = Math.round(f0 + (l.start + x.t + x.d / 2) * 30); await snap('now', f); await snap('shut', f, shut); seen.push(await apart('now', 'shut')); }
    check('プレビューの絵の口が、「あ」で開き、間（ま）で閉じる', seen[0] > 20 && seen[1] === 0, `口を閉じた絵との違い: 「あ」${seen[0]} 画素・間 ${seen[1]} 画素`);
    await shot('A-voice');
    const after = await mark(); await KEY.undo(); await sleep(150);
    check('元に戻す 1 回で、声も口も前のまま', (await mark()) === before);
    await KEY.redo(); await sleep(150);
    check('やり直す 1 回で、付いた後に戻る', (await mark()) === after);
  });

  await step('B', '時刻の無い音素・まとめて作る・録音のファイル・WAV で保存', async () => {
    await need(); srv.timed = false;
    await pickCut(1); await openStep(4);
    const before = await mark();
    await push('全部のカットの声を作る'); await voiced(3); await sleep(150);
    const ls = await Promise.all([0, 2, 3].map(line)); const fits = ls.map((l) => fit(l.mouth, voice(l.text).phones));
    check('残りの 3 個に声が付く・それぞれ 3 種類以上の形', ls.every((l) => l.sound && shapes(l.mouth).length >= 3), ls.map((l) => shapes(l.mouth)).join(' / '));
    check('時刻が無くても、声の音に合わせて形の時刻が決まる', fits.every((x) => x >= 0.7), fits.map((x) => `${(x * 100).toFixed(0)}%`).join('・'));
    await hit(`${card(1)}.querySelector('.se-when')`, 'セリフの時刻');
    check('口の作り方', (await how()) === '文の読みを、声の音に合わせました', await how());
    await KEY.undo(); await sleep(150);
    check('まとめて作った声は、元に戻す 1 回で全部戻る', (await mark()) === before);
    // 録音したファイル: 文の読みに合わせる
    srv.calls.reading = 0; nextFiles = [file('take.wav', wav(voice('すごい！もう動いてるね。', { who: 1, seed: 5 }).pcm, 24000))];
    await menu(`${card(1)}.querySelector('.ra-ibtn')`, '録音した声を付ける…', 'セリフの操作'); await voiced(2); await sleep(150);
    const l = await line(2);
    check('録音した声: セリフの文の読みを、声の音に合わせる', srv.calls.reading === 1 && (await how()) === '文の読みを、声の音に合わせました' && fit(l.mouth, voice(l.text, { who: 1, seed: 5 }).phones) >= 0.7, `読みを聞いた ${srv.calls.reading} 回・形 ${shapes(l.mouth)}・${(fit(l.mouth, voice(l.text, { who: 1, seed: 5 }).phones) * 100).toFixed(0)}%`);
    await ev(`window.__dl = null; true`);
    await menu(`${card(1)}.querySelector('.ra-ibtn')`, '声を WAV で保存', 'セリフの操作');
    const d = await downloaded();
    check('声を WAV で保存: 付けた物と同じ中身・名前は文', d.buf.equals(readFileSync(join(FIX, 'take.wav'))) && /\.wav$/.test(d.name) && d.name.includes('すごい'), `${d.name}・${d.buf.length} バイト`);
    // エンジンがいない時
    srv.on = false; nextFiles = [join(FIX, 'take.wav')];
    await menu(`${card(1)}.querySelector('.ra-ibtn')`, '録音した声を付ける…', 'セリフの操作'); await sleep(400); await idle(); await sleep(150);
    check('声のエンジンがいなくても、声の音だけから口が付く', (await how()) === '声の音だけから作りました' && shapes((await line(2)).mouth).length >= 3, `${await how()}・形 ${shapes((await line(2)).mouth)}`);
    srv.on = true; srv.timed = true;
    // 声でない物
    const m = await mark(); nextFiles = [file('text.wav', Buffer.from('これは音ではありません'))];
    await menu(`${card(1)}.querySelector('.ra-ibtn')`, '録音した声を付ける…', 'セリフの操作'); await sleep(500); await idle();
    const err = await ev(`[...document.querySelectorAll('#scene-panel .rig-err')].filter((x) => x.checkVisibility()).map((x) => x.textContent).join('') || document.getElementById('toast').textContent`);
    check('音でないファイルは、訳と次にする事を言って断る（作品はそのまま）', (await mark()) === m && /text\.wav を音として読めませんでした。WAV・MP3・M4A・OGG・FLAC を選んでください/.test(err), err);
  });

  await step('C', '口を直す・作り直す・口の動かし方', async () => {
    await need(); await pickCut(1); await openStep(4); await hit(`${card(0)}.querySelector('.se-when')`, 'セリフの時刻');
    await sx(`(window.__edits = [], d.ctx.editMouth = (x) => { window.__edits.push(x); }, 1)`);
    await push('口を直す');
    check('「口を直す」は、そのセリフの id でタイムラインを呼ぶ', (await ev(`JSON.stringify(window.__edits)`)) === J([(await line(1)).id]));
    await push('口を作り直す'); await sleep(300); await idle(); const auto = (await line(1)).mouth;
    // 手で直した事にする（用意）
    await sx(`(st.commit({ ...p, cuts: p.cuts.map((c) => ({ ...c, lines: c.lines.map((l) => (l.id === p.cuts[1].lines[0].id ? { ...l, mouthByHand: true, mouth: [{ t: 0, tag: 'closed', shape: 'n', level: 0 }, { t: 0.5, tag: 'open', shape: 'a', level: 1 }] } : l)) })) }, '用意'), 1)`); await sleep(150);
    const hand = await mark(); check('手で直した口だと分かる', (await how()) === '手で直した口です');
    await push('口を作り直す'); await sleep(150);
    check('手で直した口があると、消えると確かめる', /手で直した口は消えます/.test((await dialogText()) ?? ''), await dialogText());
    await shot('C-confirm');
    await push('やめる', 'dialog.rig-confirm button'); await sleep(150);
    check('やめると、そのまま', (await mark()) === hand);
    await push('口を作り直す'); await push('作り直す', 'dialog.rig-confirm button'); await sleep(300); await idle(); await sleep(100);
    const l = await line(1);
    check('作り直すと、自動の口に戻る（手で直した印も消える）', !l.hand && J(l.mouth) === J(auto), `口 ${l.mouth.length} 個`);
    await KEY.undo(); await sleep(150); check('元に戻す 1 回で、手で直した口に戻る', (await mark()) === hand);
    // 口の動かし方: 変えただけでは今の口は変わらない。全部を作り直すと効く
    await push('口の動かし方', '#scene-panel summary'); await sleep(150);
    await flip('あいうえおの形を使う'); await sleep(150);
    const had = await line(2);
    check('設定を変えても、今の口はまだそのまま', (await sx(`p.lips?.shapes`)) === false && shapes(had.mouth).length >= 3);
    await shot('C-lips');
    const m0 = await mark();
    await push('全部のセリフの口を作り直す'); await sleep(300); await idle(); await sleep(150);
    const now = await Promise.all([1, 2, 3].map(line));
    check('「全部のセリフの口を作り直す」で、開きと閉じだけになる', shapes(now[1].mouth) === '' && shapes(now[2].mouth) === '' && now[1].mouth.length > 2, `形 [${shapes(now[1].mouth)}] [${shapes(now[2].mouth)}]・口 ${now[1].mouth.length} 個`);
    check('手で直した口は残る', now[0].hand && now[0].mouth.length === 2);
    await KEY.undo(); await sleep(150); check('元に戻す 1 回で、全部の口が戻る', (await mark()) === m0);
    await flip('あいうえおの形を使う'); await sleep(150);
    // 口の印を選んでも、欄は閉じない
    await sx(`(st.setView({ pick: { kind: 'mouth', lineId: p.cuts[1].lines[1].id, i: 1 } }), 1)`); await sleep(200);
    const o = await ev(`({ on: ${card(1)}.classList.contains('on'), open: [...document.querySelectorAll('#scene-panel .se-h')].some((x) => x.checkVisibility() && x.textContent.startsWith('選んでいるセリフ')) })`);
    check('口の印を選んでも、そのセリフの欄が開いたまま', o.on && o.open, J(o));
  });

  await step('D', 'マイクで録る', async () => {
    const live = () => ev(`window.__mics.filter((t) => t.readyState === 'live').length`);
    const inBox = (t) => push(t, '.sv-mic button');
    const openMic = async (i) => { await menu(`${card(i)}.querySelector('.ra-ibtn')`, 'マイクで録る…', 'セリフの操作'); await waitFor(byText('.sv-mic button', '● 録る'), 15000, 'マイクが開く'); };
    await need(); await pickCut(1); await openStep(4);
    const before = await mark();
    // 許しが出ていない時: 訳と次にする事を言う → 許した後に「マイク」で開く
    await allow('denied'); await menu(`${card(1)}.querySelector('.ra-ibtn')`, 'マイクで録る…', 'セリフの操作'); await waitFor(byText('.sv-mic button', 'マイク'), 10000, 'もう一度押すボタン');
    const no = await ev(`document.querySelector('.sv-mic .se-note').textContent`); check('許しが出ていなければ、次に何をするかを言う・押すボタンは「マイク」だけ', /許しが出ていません/.test(no) && /もう一度「マイク」/.test(no) && (await ev(`[...document.querySelectorAll('.sv-mic .sv-mic-acts button')].filter((b) => b.checkVisibility()).length`)) === 1 && (await ev(`document.activeElement.textContent`)) === 'マイク', no);
    check('その文が、欄の下に隠れていない', await ev(`(() => { const r = document.querySelector('.sv-mic').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight + 1; })()`));
    await shot('D-denied'); await allow('granted'); await inBox('マイク'); await waitFor(byText('.sv-mic button', '● 録る'), 15000, 'マイクが開く'); check('許した後に「マイク」を押すと開く', (await live()) === 1); await KEY.esc(); await sleep(150);
    await openMic(1);
    const el = await ev(`(() => { const b = document.querySelector('.sv-mic'); return { under: b.parentElement === ${card(1)}, device: b.querySelector('select').selectedOptions[0]?.textContent, focus: document.activeElement.textContent }; })()`);
    check('そのセリフのすぐ下に欄が開く・使うマイクの名前・次に押す物にフォーカス', el.under && !!el.device && el.focus === '● 録る', J(el));
    // 計器: 声の所で振れ、静かな所で下がる
    const lv = []; for (let i = 0; i < 40; i++) { lv.push(await ev(`parseFloat(document.querySelector('.sv-mic .sv-meter i').style.width) || 0`)); await sleep(100); }
    check('計器が、声で振れて静けさで下がる', Math.max(...lv) > 50 && Math.min(...lv) < 25, `${Math.min(...lv)}〜${Math.max(...lv)}%`);
    const shut = await tip(`document.querySelector('.sv-mic .ra-ibtn')`, '×'); check('マイクの欄の × に乗せると「閉じる」が、切れずに出る', tipOk(shut, '閉じる'), J(shut)); await shot('D-ready');
    // 静かな所から録り始めて、声が 1 回済むまで録る（偽のマイクは 0.6 秒 静か → 1.8 秒 声 → 1.5 秒 静か、のくり返し）
    const quiet = async () => { for (let n = 0, t0 = Date.now(); n < 4 && Date.now() - t0 < 12000; await sleep(60)) n = (await ev(`parseFloat(document.querySelector('.sv-mic .sv-meter i').style.width) || 0`)) < 20 ? n + 1 : 0; };
    await waitFor(`(parseFloat(document.querySelector('.sv-mic .sv-meter i').style.width) || 0) > 40`, 10000, '声'); await quiet();
    await inBox('● 録る'); await sleep(500); await shot('D-rec');
    check('録っている間は「止める」と秒', await ev(`document.activeElement.textContent === '■ 止める' && /^\\d+\\.\\d \\/ 20 秒$/.test(document.querySelector('.sv-time').textContent)`), await ev(`document.querySelector('.sv-time').textContent`));
    await waitFor(`(parseFloat(document.querySelector('.sv-mic .sv-meter i').style.width) || 0) > 40`, 10000, '声'); await quiet();
    const long = await ev(`parseFloat(document.querySelector('.sv-time').textContent)`);
    await inBox('■ 止める'); await sleep(200);
    const got = await ev(`({ sec: parseFloat(document.querySelector('.sv-time').textContent), note: document.querySelector('.sv-mic .se-note').textContent })`);
    check('頭と終わりの静かな所が切れる', got.sec > 1.6 && got.sec < 2.4 && long > got.sec + 0.4, `録った長さ ${long} 秒 → ${got.sec} 秒（声は 1.8 秒）・「${got.note}」`);
    check('止めたら、マイクを放す', (await live()) === 0);
    await inBox('▶ 聞く'); check('聞くと鳴る（もう一度で止まる）', await ev(`!!${byText('.sv-mic button', '■ 止める')}`)); await inBox('■ 止める');
    await inBox('やり直す'); await waitFor(byText('.sv-mic button', '● 録る'), 15000, 'もう一度開く');
    check('「やり直す」で、もう一度マイクが開く', (await live()) === 1); check('ここまで、作品は変わっていない', (await mark()) === before);
    await inBox('● 録る'); await sleep(2600); await inBox('■ 止める'); await sleep(200); await shot('D-done');
    await inBox('使う'); await voiced(2); await sleep(200);
    const l = await line(2);
    check('「使う」で、声と口が付く・欄は閉じる', l.sound?.mime === 'audio/wav' && shapes(l.mouth).length >= 3 && !(await ev(`!!document.querySelector('.sv-mic')`)), `声 ${l.sound?.duration.toFixed(2)} 秒・形 ${shapes(l.mouth)}`);
    check('効果音の札には並ばない', !(await ev(`[...document.querySelectorAll('#scene-panel .se-chips .btn')].some((b) => /マイク/.test(b.textContent))`)));
    await KEY.undo(); await sleep(150); check('元に戻す 1 回で、録る前に戻る', (await mark()) === before);

    // 放す時: 欄を閉じる・別のセリフを選ぶ・段を閉じる・画面を替える・ページを離れる
    await openMic(1); await KEY.esc(); await sleep(150); check('Esc で欄を閉じると、放す', (await live()) === 0 && !(await ev(`!!document.querySelector('.sv-mic')`)) && (await sx(`st.view.pick.kind`)) === 'line');
    await openMic(1); await hit(`document.querySelector('.sv-mic .ra-ibtn')`, '欄を閉じる'); check('× で閉じると、放す・フォーカスは「…」に戻る', (await live()) === 0 && await ev(`document.activeElement === ${card(1)}.querySelector('.ra-ibtn')`));
    await openMic(1); await hit(`${card(0)}.querySelector('.se-when')`, '別のセリフ'); await sleep(350); check('別のセリフを選ぶと、放す', (await live()) === 0);
    await openMic(1); await hit(`document.querySelector('#scene-panel details[data-step="3"] > summary')`, 'ほかの段の見出し'); await sleep(450); check('ほかの段を開くと、放す', (await live()) === 0);
    await openStep(4); await openMic(1); await press('0', 'Digit0', 48, { alt: true }); await waitFor(`document.getElementById('app').dataset.ws !== 'scene'`, 5000, 'ほかの画面'); await sleep(450); check('ほかの画面へ移ると、放す', (await live()) === 0);
    await press('-', 'Minus', 189, { alt: true }); await waitFor(`document.getElementById('app').dataset.ws === 'scene'`, 5000, '11'); await openStep(4);
    // 録っている途中で離れたら、そこまでの声は残る
    await openMic(1); await inBox('● 録る'); await sleep(2500); await hit(`${card(0)}.querySelector('.se-when')`, '別のセリフ'); await sleep(350);
    check('録っている途中で別のセリフを選ぶと、放すが、そこまでの声は残る', (await live()) === 0 && await ev(`!!${byText('.sv-mic button', '使う')}`));
    await menu(`${card(0)}.querySelector('.ra-ibtn')`, 'マイクで録る…', 'セリフの操作'); await sleep(200);
    check('使っていない声があるまま、ほかのセリフを録ろうとすると、確かめる', /まだ使っていません/.test((await dialogText()) ?? ''), await dialogText());
    await push('やめる', 'dialog.rig-confirm button'); await hit(`document.querySelector('.sv-mic .ra-ibtn')`, '欄を閉じる');
    await openMic(1); await ev(`addEventListener('pagehide', () => localStorage.setItem('e2e.mics', JSON.stringify(window.__mics.map((t) => t.readyState)))); true`);
    await open({ keep: true }); const left = JSON.parse(await ev(`localStorage.getItem('e2e.mics')`)); check('ページを離れると、放す', left.length > 0 && left.every((x) => x === 'ended'), `${left.length} 本`);
  });

  await step('E', '録音した声をまとめて付ける: 名前つきの 3 本', async () => {
    await sample(); await pickCut(1);
    const before = await mark();
    const T = Object.keys(READ);
    const named = [file('はじめての動画.wav', wav(voice(T[0]).pcm, 24000)), file('ハル_すごい！もう動いてるね。.wav', wav(voice(T[2], { who: 1 }).pcm, 24000)), file('voice_04.wav', wav(voice(T[3], { who: 1 }).pcm, 24000))];
    await openBulk(); await shot('E-empty');
    await give(named);
    const r = await rowsNow();
    check('名前の文と番号で、合うセリフに当たる（訳も出る）', r.length === 4 && r[0].file === 'はじめての動画' && r[0].why === '文が合う' && r[1].file === '付けない' && r[2].file.startsWith('ハル_') && r[2].why === '文が合う' && r[3].file === 'voice_04' && r[3].why === '番号が合う', r.map((x) => `${x.file}（${x.why}）`).join('・'));
    check('残りの数が出る・ボタンに個数', /音の無いセリフ 1 個/.test(await bulkSum()) && /使っていない音 0 個/.test(await bulkSum()) && (await goText()) === '付ける（3 個）', `${await bulkSum()}・${await goText()}`);
    await shot('E-table');
    const tips = [[`${row(0)}.querySelector('.se-play')`, '聞く'], [`${row(1)}.querySelector('.se-play')`, '付ける音がありません'], [`document.querySelector('.sv-bulk .dialog-head .sv-x')`, '閉じる']]; const seen = [];
    for (const [find, text] of tips) { const x = await tip(find, text); seen.push({ ok: tipOk(x, text), x }); if (text === '付ける音がありません') await shot('E-tip'); }
    check('絵だけのボタンに乗せると、何のボタンか・押せない訳が、切れずに出る', seen.every((x) => x.ok), seen.map((x) => (x.ok ? x.x.text : J(x.x))).join('・'));
    await hit(`${row(0)}.querySelector('.se-play')`, '▶'); check('▶ で、付ける前に聞ける', (await ev(`${row(0)}.querySelector('.se-play').getAttribute('aria-pressed')`)) === 'true'); await hit(`${row(0)}.querySelector('.se-play')`, '■');
    check('ここまで、作品は変わっていない', (await mark()) === before);
    await inBulk('付ける（3 個）'); await waitFor(`!document.querySelector('dialog.sv-bulk')`, 60000, '付け終わる'); await sleep(200);
    const ls = await Promise.all([0, 1, 2, 3].map(line));
    check('3 個に声と口（3 種類以上の形）が付く・割り当ての無いセリフはそのまま', [0, 2, 3].every((i) => ls[i].sound && shapes(ls[i].mouth).length >= 3) && !ls[1].sound, ls.map((l) => (l.sound ? shapes(l.mouth) : 'なし')).join(' / '));
    check('口は文の読みに合う', fit(ls[2].mouth, voice(T[2], { who: 1 }).phones) >= 0.7 && fit(ls[3].mouth, voice(T[3], { who: 1 }).phones) >= 0.7, [2, 3].map((i) => `${(fit(ls[i].mouth, voice(T[i], { who: 1 }).phones) * 100).toFixed(0)}%`).join('・'));
    check('付けた数を知らせる', /3 個のセリフに声を付けました/.test(await note()), await note());
    await shot('E-done');
    const cuts = await sx(`p.cuts.every((c) => c.lines.every((l) => l.start + l.duration <= c.duration + 1e-6))`); check('声がはみ出すカットは伸びる', cuts);
    // もう一度開く: 声のある物は「入れ替え」と分かる・声の無い物だけにもできる
    await openBulk(); await give([file('あとから.wav', wav(voice(T[1]).pcm, 24000))]); let again = await rowsNow();
    check('声のあるセリフには「今の声と入れ替え」と出る', again.length === 4 && again[0].file === 'あとから' && /今の声と入れ替え/.test(again[0].why), again.map((x) => `${x.file}（${x.why}）`).join('・'));
    await flip('声の無いセリフだけ', '.sv-bulk'); await sleep(100); again = await rowsNow(); check('声の無いセリフだけにすると、そこへ当たる', again.length === 1 && again[0].file === 'あとから' && again[0].text === T[1], J(again)); await KEY.esc(); await sleep(150);
    await KEY.undo(); await sleep(150); check('元に戻す 1 回で、全部戻る', (await mark()) === before);
  });

  await step('F', 'まとめて付ける: 並びの順だけ・手で直す・やめる・中止', async () => {
    await sample(); await pickCut(1);
    const before = await mark(); const T = Object.keys(READ);
    const abc = ['いち', 'に', 'さん'].map((n, i) => file(`${n}.wav`, wav(voice(T[i]).pcm, 24000)));
    await openBulk(); await give(abc);
    let r = await rowsNow(); check('名前で分からなければ、並びの順', J(r.map((x) => x.file)) === J(['いち', 'に', 'さん', '付けない']) && r[0].why === '並びの順', r.map((x) => x.file).join('・'));
    await menu(`${row(1)}.querySelector('.ra-ibtn')`, 'このセリフは録っていない（下の音を 1 つずつ下へ）', '行の操作'); await sleep(150);
    r = await rowsNow(); check('録っていないセリフを飛ばすと、下が 1 つずつずれる', J(r.map((x) => x.file)) === J(['いち', '付けない', 'に', 'さん']), r.map((x) => x.file).join('・'));
    await shot('F-skip'); const more = await tip(`${row(0)}.querySelector('.ra-ibtn')`, '…'); check('「…」に乗せると「ずれを直す」が、切れずに出る', tipOk(more, 'ずれを直す'), J(more));
    await inBulk('自動の割り当てに戻す'); await sleep(100); r = await rowsNow(); check('自動の割り当てに戻せる', J(r.map((x) => x.file)) === J(['いち', 'に', 'さん', '付けない']));
    await menu(`${row(0)}.querySelector('.ra-ibtn')`, 'この音は使わない（下の音を 1 つずつ上へ）', '行の操作'); await sleep(150);
    r = await rowsNow(); check('要らない音を外すと、下が 1 つずつ上がる', J(r.map((x) => x.file)) === J(['に', 'さん', '付けない', '付けない']) && /使っていない音 1 個（いち）/.test(await bulkSum()), `${r.map((x) => x.file).join('・')}・${await bulkSum()}`);
    await inBulk('自動の割り当てに戻す'); await sleep(100);
    await choose(0, 'さん'); r = await rowsNow();
    check('選び直せる（使っている音なら入れ替わる・ほかの行は動かない）', J(r.map((x) => x.file)) === J(['さん', 'に', 'いち', '付けない']) && r[0].why === '自分で選んだ', r.map((x) => `${x.file}（${x.why}）`).join('・'));
    await give([file('text2.wav', Buffer.from('音ではない'))]); r = await rowsNow();
    const err = await ev(`document.querySelector('.sv-bulk .rig-err').textContent`); check('読めないファイルは名前を言う・割り当てはそのまま', /text2\.wav/.test(err) && r[0].file === 'さん', err);
    await shot('F-swap');
    await give([abc[0]]); check('同じファイルをもう一度選ぶと、もう入っていると言う', /「いち\.wav」は、もう入っています/.test(await ev(`document.querySelector('.sv-bulk .rig-err').textContent`)) && (await rowsNow())[0].file === 'さん');
    await inBulk('やめる'); await sleep(150); check('自分で選び直した後は、閉じる前に確かめる', /選び直した割り当ては消えます/.test((await dialogText()) ?? ''), await dialogText());
    await push('やめる', 'dialog.rig-confirm button'); await sleep(150); check('確かめる窓で「やめる」なら、表はそのまま', (await rowsNow())[0].file === 'さん');
    await inBulk('やめる'); await push('閉じる', 'dialog.rig-confirm button'); await sleep(150); check('やめると、1 つも変わらない', (await mark()) === before && !(await ev(`!!document.querySelector('dialog.sv-bulk')`)));
    // 窓へ落とす（本物のドラッグ）。後ろの画面（絵を開く所）へは渡らない
    await openBulk(); const b = await ev(`(() => { const r = document.querySelector('dialog.sv-bulk').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 30 }; })()`);
    for (const t of ['dragEnter', 'dragOver', 'drop']) { await send('Input.dispatchDragEvent', { type: t, x: b.x, y: b.y, data: { items: [], files: abc, dragOperationsMask: 1 } }); await sleep(120); if (t === 'dragOver') check('落とせる所だと分かる・後ろの画面は反応しない', await ev(`document.querySelector('dialog.sv-bulk').classList.contains('sv-over') && !document.querySelector('.drop-overlay.show')`)); }
    await bulkIdle(); await sleep(150); check('窓へ落としても入る', (await rowsNow()).length === 4 && (await goText()) === '付ける（3 個）' && (await sx(`p.sounds.length`)) === 0, await goText());
    // 行の「…」: Esc はメニューだけ閉じる・選んだ後のフォーカスは、その行に残る
    await hit(`${row(1)}.querySelector('.ra-ibtn')`, '行の操作'); await KEY.esc(); await sleep(100); check('行のメニューの Esc は、メニューだけを閉じる', await ev(`!!document.querySelector('dialog.sv-bulk[open]') && !document.querySelector('.ra-menu')`));
    await KEY.enter(); await sleep(120); await KEY.enter(); await sleep(150); check('キーだけで飛ばせる・フォーカスは、その行の選びへ', (await rowsNow())[1].file === '付けない' && await ev(`document.activeElement === ${row(1)}.querySelector('select')`));
    await inBulk('自動の割り当てに戻す'); await KEY.esc(); await sleep(150); check('自動に戻した後の Esc は、確かめずに閉じる', !(await ev(`!!document.querySelector('dialog[open]')`)) && (await mark()) === before);
    for (const [how2, close] of [['Esc', KEY.esc], ['×', () => hit(`document.querySelector('.sv-bulk .sv-x')`, '閉じる')]]) { await openBulk(); await give(abc); await close(); await sleep(200); check(`${how2} で閉じても、1 つも変わらない`, (await mark()) === before && !(await ev(`!!document.querySelector('dialog.sv-bulk')`))); }
    // 途中で中止
    await openBulk(); await give(abc); srv.wait = 1500; await inBulk('付ける（3 個）'); await waitFor(`document.querySelector('.sv-bulk .rig-busy-text')?.textContent.includes('（1 / 3）')`, 10000, '進みが出る'); await sleep(300); await shot('F-busy');
    await inBulk('中止'); await bulkIdle(); srv.wait = 0; await sleep(200);
    check('途中で中止すると、表に戻る・1 つも変わらない', (await mark()) === before && (await rowsNow()).length === 4 && (await goText()) === '付ける（3 個）');
    srv.wait = 1500; await inBulk('付ける（3 個）'); await sleep(500); await KEY.esc(); await bulkIdle(); srv.wait = 0; await sleep(150);
    check('途中の Esc は、中止だけ（窓は閉じない）', (await mark()) === before && await ev(`!!document.querySelector('dialog.sv-bulk[open]')`));
    await KEY.esc(); await sleep(150); check('もう一度 Esc で閉じる', !(await ev(`!!document.querySelector('dialog.sv-bulk')`)));
  });

  await step('G', 'まとめて付ける: 1 本の長い録音を切り分ける', async () => {
    await need(); await pickCut(1); const before = await mark(); const T = Object.keys(READ);
    const all = T.map((t, i) => voice(t, { lead: 0, seed: i + 3, who: i % 2 })); const long = file('収録.wav', wav(joined(all, [1.0, 0.75, 1.0]), 24000));
    const made = () => ev(`document.querySelector('.sv-bulk .sv-cut .se-note').textContent`); const count = async () => Number(/(\d+) 個に/.exec(await made())?.[1]);
    await openBulk(); await give([long]);
    check('1 本だけなら、間で切り分ける', (await count()) === 4 && (await rowsNow()).every((x) => x.why === '並びの順'), `${await made()}・${(await rowsNow()).map((x) => x.file).join('・')}`);
    await shot('G-split');
    const at = await ev(`(() => { const i = document.querySelector('.sv-bulk .sv-cut input[type=range]'); i.focus(); return Number(i.value); })()`);
    const seen = [[at, await count()]];
    for (let v = at; v < 0.849; v += 0.05) await KEY.right();
    await sleep(250); seen.push([0.85, await count()]);
    for (let v = 0.85; v > 0.201; v -= 0.05) await KEY.left();
    await sleep(250); seen.push([0.2, await count()]);
    check('つまみで、切る数がその場で変わる', seen[1][1] === 3 && seen[2][1] > 4, seen.map(([v, n]) => `${v.toFixed(2)} 秒 → ${n} 個`).join('・'));
    for (let v = 0.2; v < 0.349; v += 0.05) await KEY.right();
    await sleep(250);
    // 手で選び直した物は、切り直しても戻らない
    const r0 = await rowsNow(); await choose(0, r0[3].file); let r = await rowsNow();
    check('切り分けた音も、選び直せる', r[0].file === r0[3].file && r[3].file === r0[0].file && r[0].why === '自分で選んだ', r.map((x) => x.file).join('・'));
    await ev(`document.querySelector('.sv-bulk .sv-cut input[type=range]').focus()`); for (let i = 0; i < 10; i++) await KEY.right(); await sleep(250); const n = await count(); r = await rowsNow();
    check('つまみで切り直しても、手で選んだ所は戻らない', n === 3 && r[0].file === r0[3].file && r[3].file === r0[0].file, `${n} 個・${r.map((x) => `${x.file}（${x.why}）`).join('・')}`);
    await inBulk('自動の割り当てに戻す'); await ev(`document.querySelector('.sv-bulk .sv-cut input[type=range]').focus()`); for (let i = 0; i < 10; i++) await KEY.left(); await sleep(250);
    check('ここまで、作品は変わっていない', (await mark()) === before);
    await inBulk('付ける（4 個）'); await waitFor(`!document.querySelector('dialog.sv-bulk')`, 60000, '付け終わる'); await sleep(200);
    const ls = await Promise.all([0, 1, 2, 3].map(line));
    check('4 個とも、自分の所の声だけが付く', ls.every((l, i) => l.sound && Math.abs(l.sound.duration - all[i].duration) < 0.35 && shapes(l.mouth).length >= 3), ls.map((l, i) => `${l.sound?.duration.toFixed(2)} 秒（元 ${all[i].duration.toFixed(2)}）`).join('・'));
    await KEY.undo(); await sleep(150); check('元に戻す 1 回で、全部戻る', (await mark()) === before);
  });

  await step('H', '表情: 札 → 絵が変わる・長さ・なじませ・つまみ', async () => {
    await sample(); await pickCut(1);
    await hit(`document.querySelector('#scene-panel details[data-step="3"] > summary')`, 'キャラと絵'); await sleep(200);
    await push('アキ', '#scene-panel .se-item-name'); const f0 = await sx(`Math.round(p.cuts[0].duration * p.fps)`);
    const chip = (t) => push(t, '#scene-panel .se-chips[aria-label="表情の札"] button');
    await cursor(f0 + 60); const before = await mark(); await snap('素の顔', f0 + 90); await snap('前のコマ', f0 + 58); await shot('H-before');
    await chip('ジト目'); let a = await actor();
    check('札を押すと、今の時刻から次の表情までの段が入る', a.faces.length === 1 && Math.abs(a.faces[0].start - 2) < 0.02 && a.faces[0].duration === null && a.faces[0].name === 'ジト目', J(a.faces.map((f) => [f.name, f.start, f.duration])));
    await snap('ジト目', f0 + 90); await snap('前のコマ2', f0 + 58);
    check('絵の顔が変わる・始まる前の絵は変わらない', (await apart('素の顔', 'ジト目')) > 100 && (await apart('前のコマ', '前のコマ2')) === 0, `違う画素 ${await apart('素の顔', 'ジト目')}・始まる前 ${await apart('前のコマ', '前のコマ2')}`);
    check('足した段が選ばれて、顔がいっぱいに出た所が見える', (await pick()).kind === 'face' && (await sx(`st.view.frame`)) >= f0 + 65 && (await ev(`${byText('#scene-panel .se-chips[aria-label="表情の札"] button', 'ジト目')}.getAttribute('aria-pressed')`)) === 'true', `コマ ${(await sx(`st.view.frame`)) - f0}`);
    await shot('H-jito');
    await chip('怒り'); a = await actor(); check('続けて別の札を押すと、同じ段の顔が替わる（重ねない）', a.faces.length === 1 && a.faces[0].name === '怒り', J(a.faces.map((f) => f.name)));
    await cursor(f0 + 120); check('時刻を動かすと、足したばかりの段の選びは外れる', (await pick()).kind === 'item');
    await chip('見開く'); a = await actor(); check('別の時刻で押すと、次の段が足される', a.faces.length === 2 && Math.abs(a.faces[1].start - 4) < 0.02, J(a.faces.map((f) => [f.name, +f.start.toFixed(2)])));
    await KEY.undo(); await sleep(150); check('1 つの札は、元に戻す 1 回', (await actor()).faces.length === 1);
    // 並びから選ぶ → 名前・長さ・なじませ・始まり
    await push('怒り', '#scene-panel .sv-cues .se-item-name'); await sleep(150); check('並びを押すと、その段を選んで、その顔が見える所へ移る', (await pick()).kind === 'face' && (await sx(`st.view.frame`)) >= f0 + 60);
    await type(`[...document.querySelectorAll('#scene-panel .field')].find((f) => f.checkVisibility() && f.textContent.trim().startsWith('表情の名前'))?.querySelector('input')`, 'ぷんぷん', '表情の名前'); check('名前を変えられる', (await actor()).faces[0].name === 'ぷんぷん' && await ev(`!!${byText('#scene-panel .sv-cues .se-item-name', 'ぷんぷん')}`));
    await push('秒で決める', '#scene-panel .seg button'); await type(numberBox('続ける'), '0.8', '続ける'); a = await actor();
    await snap('終わった後', f0 + 90); check('秒で決めると、その長さで終わり、元の顔に戻る', a.faces[0].duration === 0.8 && (await apart('素の顔', '終わった後')) === 0, `長さ ${a.faces[0].duration} 秒・終わった後の違い ${await apart('素の顔', '終わった後')} 画素`);
    await push('次の表情まで', '#scene-panel .seg button'); check('「次の表情まで」に戻せる', (await actor()).faces[0].duration === null);
    await type(numberBox('始まり'), '1.5', '始まり'); check('始まりを変えられる', Math.abs((await actor()).faces[0].start - 1.5) < 0.02);
    await hit(slider('なじませ'), 'なじませ'); for (let i = 0; i < 3; i++) await KEY.right(); await sleep(150); check('なじませ（矢印キー）', (await actor()).faces[0].fade > 0.3, `${(await actor()).faces[0].fade} 秒`);
    // つまみを引く: 引いている間は見るだけ・離したら 1 手・Esc で戻る
    await push('顔を細かく決める', '#scene-panel summary'); await sleep(150); const m0 = await mark();
    const drag = async (label, to, end) => { const r = await spot(slider(label), label); const v = await ev(`(() => { const i = ${slider(label)}; return (i.value - i.min) / (i.max - i.min); })()`); const x0 = r.l + 8 + (r.w - 16) * v; const x1 = r.l + 8 + (r.w - 16) * to; await mouse('mouseMoved', x0, r.y); await mouse('mousePressed', x0, r.y); for (let i = 1; i <= 8; i++) { await mouse('mouseMoved', x0 + ((x1 - x0) * i) / 8, r.y, { buttons: 1 }); await sleep(25); } const mid = { preview: await sx(`st.previewing`), gaze: (await actor()).faces[0].face }; if (end) await end(); await mouse('mouseReleased', x1, r.y); await sleep(150); return mid; };
    const mid = await drag('視線（横）', 0.95); a = await actor();
    check('視線のつまみ: 引いている間は見るだけ・離すと決まる', mid.preview === true && mid.gaze.gazeX > 0.7 && a.faces[0].face.gazeX > 0.7 && !(await sx(`st.previewing`)), `視線 ${a.faces[0].face.gazeX}`);
    await shot('H-gaze'); const del = await tip(`document.querySelector('#scene-panel .sv-cues .sv-x')`, '並びの ×'); check('並びの × に乗せると「消す」が、切れずに出る', tipOk(del, '消す'), J(del)); await shot('H-tip');
    await KEY.undo(); await sleep(150); check('引いた分は、元に戻す 1 回', (await mark()) === m0);
    const esc = await drag('まぶた', 0.95, KEY.esc); check('引いている途中の Esc で、元に戻る', esc.preview === true && (await mark()) === m0 && (await pick()).kind === 'face');
    // 話していない時の口: アキのセリフは 0.5〜3.4 秒。5 秒の所の口の絵が変わる
    await snap('口1', f0 + 150); await hit(`document.querySelector('#scene-panel select[aria-label="話していない時の口"]') ?? [...document.querySelectorAll('#scene-panel .field')].find((f) => f.checkVisibility() && f.textContent.trim().startsWith('話していない時の口'))?.querySelector('select')`, '話していない時の口'); await sleep(120);
    await press('ArrowDown', 'ArrowDown', 40); await press('ArrowDown', 'ArrowDown', 40); await KEY.enter(); await sleep(200); await snap('口2', f0 + 150);
    check('話していない時の口を選ぶと、口の絵が変わる', (await actor()).faces[0].mouth === '開き' && (await apart('口1', '口2')) > 10, `${(await actor()).faces[0].mouth}・違う画素 ${await apart('口1', '口2')}`);
    await hit(`document.querySelector('#scene-panel .sv-cues .sv-x')`, '×'); a = await actor(); check('× で消せる・選びはキャラに戻る', a.faces.length === 0 && (await pick()).kind === 'item');
    void before;
  });

  await step('I', '衣装: ここから着替える', async () => {
    await need(); await pickCut(1); const f0 = await sx(`Math.round(p.cuts[0].duration * p.fps)`); await openStep(3); await push('アキ', '#scene-panel .se-item-name');
    const wear = (t) => push(t, '#scene-panel .se-chips[aria-label="ここから着替える"] button');
    await cursor(f0 + 60); await snap('服1', f0 + 60); await snap('服0', f0 + 59); await wear('色違い'); await sleep(100); let a = await actor(); await snap('服1b', f0 + 60); await snap('服0b', f0 + 59);
    check('今の時刻から着替える（絵も変わる・その前は変わらない）', a.keys.length === 1 && Math.abs(a.keys[0].t - 2) < 0.02 && (await apart('服1', '服1b')) > 500 && (await apart('服0', '服0b')) === 0, `違う画素 ${await apart('服1', '服1b')}・着替える前 ${await apart('服0', '服0b')}`);
    await shot('I-skin');
    await cursor(f0 + 120); await wear('取り込んだときの見た目'); a = await actor(); await snap('服2', f0 + 120); check('もう一度着替えて戻せる', a.keys.length === 2 && a.keys[1].skinId === null);
    const m = await mark(); await wear('取り込んだときの見た目'); check('もう着ている服を押しても、何も積まない', (await mark()) === m);
    await hit(`document.querySelectorAll('#scene-panel .sv-cues[aria-label="着替えの並び"] .se-item-name')[0]`, '着替えの並び'); await sleep(150); check('並びを押すと、その時刻へ移る', (await pick()).kind === 'skin' && (await sx(`st.view.frame`)) === f0 + 60);
    await wear('基本'); a = await actor(); check('選んだ着替えの服を替えられる', a.keys.length === 2 && a.keys[0].skinId === 'skin1', J(a.keys));
    await hit(`document.querySelectorAll('#scene-panel .sv-cues[aria-label="着替えの並び"] .sv-x')[1]`, '×'); a = await actor(); check('× で消せる', a.keys.length === 1);
    await cursor(f0); await push('アキ', '#scene-panel .se-item-name'); await wear('色違い'); a = await actor(); check('カットの頭では、初めの見た目が替わる（切り替えは増えない）', a.skin === 'skin2' && a.keys.length === 1, J({ skin: a.skin, keys: a.keys.length }));
    check('「初めの見た目」の選びも合っている', (await ev(`[...document.querySelectorAll('#scene-panel .field')].find((f) => f.checkVisibility() && f.textContent.trim().startsWith('初めの見た目'))?.querySelector('select').selectedOptions[0].textContent`)) === '色違い');
  });

  await step('J', '① の出演者に .ammotion を足す', async () => {
    const { motionToJson } = await import(new URL('../src/rig/motion-edit.ts', import.meta.url).href);
    const motion = (name, views) => ({ version: 1, id: 'cm-e2e', name, family: 'humanoid', views, duration: 1, loop: true, builtin: false, tracks: [{ bone: 'armUpperL', prop: 'rot', keys: [{ t: 0, v: 0, ease: 'inOut' }, { t: 0.5, v: -90, ease: 'inOut' }, { t: 1, v: 0, ease: 'inOut' }] }] });
    const add = async (paths) => { nextFiles = paths; await openStep(1); await menu(`[...document.querySelectorAll('#scene-panel .se-asset')].find((x) => x.textContent.includes('アキ')).querySelector('.ra-ibtn')`, '動きを足す…（.ammotion）', 'アキの操作'); await sleep(400); await idle(); await sleep(150); };
    const ok = file('ばんざい.ammotion', motionToJson(motion('ばんざい', ['front']))); const side = file('横.ammotion', motionToJson(motion('横むき', ['side']))); const junk = file('こわれた.ammotion', 'これは動きではありません');
    await need(); const before = await mark(); await add([ok]);
    check('動きが足される・知らせに使う所が出る', (await sx(`p.cast.find((c) => c.name === 'アキ').motions.map((m) => m.name)`)).includes('ばんざい') && /「ばんざい」を「アキ」に足しました/.test(await note()), await note());
    await shot('J-added');
    await openStep(3); await sx(`(st.setView({ cutId: p.cuts[1].id, pick: { kind: 'item', id: p.cuts[1].items.find((x) => x.name === 'アキ').id }, frame: 80 }), 1)`); await sleep(200);
    check('「キャラと絵」の「動き」に並ぶ', await ev(`[...document.querySelectorAll('#scene-panel .se-motions .btn')].some((b) => b.textContent.trim() === 'ばんざい')`));
    const m1 = await mark(); await add([ok]); check('同じ動きをもう一度入れても、重ねない', (await mark()) === m1 && /もう「アキ」の動きに入っています/.test(await note()), await note());
    const err = () => ev(`[...document.querySelectorAll('#scene-panel .rig-err')].filter((x) => x.checkVisibility()).map((x) => x.textContent).join('')`);
    const two = file('ならぶ.ammotion', motionToJson({ ...motion('ならぶ', ['front']), id: 'cm-e2e2' })); await add([junk, two]); check('読めない物が混ざっていても、読める物は足す・読めない物の名前と、次に何をするか（1 回だけ）を言う', /ならぶ/.test(J(await sx(`p.cast.find((c) => c.name === 'アキ').motions.map((m) => m.name)`))) && (await err()) === '「こわれた.ammotion」を読めませんでした。動きのファイルではないか、壊れています。アセットメーカーで書き出した .ammotion を選んでください', await err()); await shot('J-error'); await KEY.undo(); await sleep(150);
    await add([side]); check('合わない向きの動きは、訳を言って断る', (await mark()) === m1 && /横向きのキャラのための動き/.test(await err()), await err());
    await add([junk]); check('壊れたファイルは、訳を言って断る', (await mark()) === m1 && (await err()).length > 4, await err());
    const newer = file('あたらしい版.ammotion', J({ ...JSON.parse(motionToJson(motion('あたらしい版', ['front']))), version: 2 })); await add([newer]); check('訳だけでは次にする事が分からない物（知らない版）にも、次に何をするかを 1 回だけ足す', (await mark()) === m1 && (await err()) === '「あたらしい版.ammotion」を読めませんでした。知らない版の動きです。「アニメ」で書き出した .ammotion を選んでください', await err());
    await KEY.undo(); await sleep(150); check('元に戻す 1 回', (await mark()) === before); await KEY.redo(); await sleep(150);
    // その動きを使ってから、アニメの今のキャラ（その動きを持っていない人形）に入れ替える: 無くなった動きの名前を言う
    await pickCut(1); await openStep(3); await push('アキ', '#scene-panel .se-item-name'); await push('ばんざい', '#scene-panel .se-motions button'); const m2 = await mark();
    await press('0', 'Digit0', 48, { alt: true }); await waitFor(`document.getElementById('app').dataset.ws === 'rig'`, 5000, 'アニメ'); await push('サンプルで試す', '.rg-empty button'); await waitFor(`document.querySelector('.rg-empty')?.hidden === true`, 20000, 'アニメのサンプル'); await sleep(400);
    await press('-', 'Minus', 189, { alt: true }); await waitFor(`document.getElementById('app').dataset.ws === 'scene'`, 5000, '11'); await openStep(1);
    await menu(`[...document.querySelectorAll('#scene-panel .se-asset')].find((x) => x.textContent.includes('アキ')).querySelector('.ra-ibtn')`, 'アニメの今のキャラに入れ替える', 'アキの操作'); await sleep(400); await idle();
    check('入れ替えで無くなった動きの名前が出る', /無くなった動き（ばんざい）の所は「待機」にしました/.test(await note()), await note());
    await KEY.undo(); await sleep(150); check('元に戻す 1 回で、入れ替える前に戻る', (await mark()) === m2);
  });

  await step('K', '保存して開き直す', async () => {
    // 声・手で直した口・表情・衣装・動きの入った作品にしてから、保存する
    await need(); await openStep(4); await pickCut(1); await hit(`${card(0)}.querySelector('.btn')`, '声を作る'); await voiced(1); await sleep(100);
    await openStep(3); await push('アキ', '#scene-panel .se-item-name'); const f0 = await sx(`Math.round(p.cuts[0].duration * p.fps)`); await cursor(f0 + 90); await push('困り', '#scene-panel .se-chips[aria-label="表情の札"] button');
    await sx(`(st.commit({ ...p, lips: { fps: 12, hold: 2, lead: 0, lips: true, shapes: true }, cuts: p.cuts.map((c, i) => (i === 2 ? { ...c, lines: c.lines.map((l) => ({ ...l, mouthByHand: true, mouth: [{ t: 0, tag: 'closed', shape: 'n', level: 0 }, { t: 0.5, tag: 'open', shape: 'u', level: 0.4 }] })) } : c)) }, '用意'), 1)`);
    const look = `({ lips: p.lips, cast: p.cast.map((c) => [c.name, c.motions]), cuts: p.cuts.map((c) => ({ d: c.duration, lines: c.lines.map((l) => [l.text, l.start, l.duration, l.mouthByHand ?? false, l.mouth]), items: c.items.map((x) => [x.name, x.faces ?? [], x.skinKeys ?? [], x.skinId ?? null]) })), sounds: p.sounds.map((s) => [s.name, s.mime, s.bytes.length, s.voice ?? null]) })`;
    const a = J(await sx(look)); const pic = (n) => snap(n, f0 + 100).then(() => ev(`(() => { let x = 2166136261; for (const v of window.__pics[${J(n)}]) x = Math.imul(x ^ v, 16777619); return x >>> 0; })()`)); const pa = await pic('保存前');
    await ev(`document.activeElement?.blur(); window.__dl = null; true`); await KEY.save(); const d = await downloaded(60000); const path = file('保存.amscene', d.buf);
    await open(); await press('-', 'Minus', 189, { alt: true }); await waitFor(`document.getElementById('app').dataset.ws === 'scene' && !!window.__am.scene`, 15000, '11 が開く'); await sleep(300);
    nextFiles = [path]; await menu(`document.querySelector('#scene-panel .rig-more')`, '作品を開く…（Ctrl+O）', '作品の操作'); await waitFor(`${S}.store.project.cuts.length === 3`, 30000, '開き直す'); await idle(); await sleep(400);
    const b = J(await sx(look)); const pb = await pic('開いた後');
    check('声・口（手で直した口も）・表情・衣装・動き・口の設定が、そのまま戻る', a === b, a === b ? `${(d.buf.length / 1024).toFixed(0)} KB` : `${a.length} 字と ${b.length} 字`);
    check('絵も同じ（全部の画素）', pa === pb, `${pa}・${pb}`);
    await pickCut(2); await openStep(4); await hit(`${card(0)}.querySelector('.se-when')`, 'セリフの時刻'); check('手で直した口だと、開き直しても分かる', (await how()) === '手で直した口です', await how());
  });

  await step('L', 'キーボードだけ: まとめて付ける・マイク', async () => {
    await sample(); await pickCut(1); await openStep(4); const before = await mark(); const T = Object.keys(READ);
    const focusText = () => ev(`(document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? '').trim().slice(0, 40)`);
    const tabTo = async (t, max = 60) => { for (let i = 0; i < max; i++) { if ((await focusText()) === t) return true; await KEY.tab(); } return false; };
    await ev(`document.querySelector('#scene-panel details[data-step="4"] > summary').focus(); true`);
    check('Tab で「録音した声をまとめて…」へ届く', await tabTo('録音した声をまとめて…'));
    await KEY.enter(); await sleep(250); check('開くと、最初に押す物にフォーカス', (await focusText()) === 'ファイルを選ぶ…');
    nextFiles = T.slice(0, 3).map((t, i) => file(`k${i + 1}.wav`, wav(voice(t).pcm, 24000))); await KEY.enter(); await sleep(300); await bulkIdle(); await sleep(150);
    check('読み終わると「付ける」にフォーカス', (await focusText()) === '付ける（3 個）', await focusText());
    await KEY.enter(); await waitFor(`!document.querySelector('dialog.sv-bulk')`, 60000, '付け終わる'); await sleep(200);
    check('Enter だけで付く・フォーカスは開いたボタンに戻る', (await mark()) !== before && (await focusText()) === '録音した声をまとめて…', await focusText());
    await KEY.undo(); await sleep(150);
    // マイク
    await ev(`${card(0)}.querySelector('.ra-ibtn').focus(); true`); await KEY.enter(); await sleep(150); for (let i = 0; i < 8 && (await focusText()) !== 'マイクで録る…'; i++) await KEY.down(); await KEY.enter();
    await waitFor(`document.activeElement?.textContent === '● 録る'`, 15000, 'マイクが開いて、録るボタンにフォーカス'); await KEY.space(); await sleep(2600); const playing = await sx(`st.view.playing`); await KEY.space(); await sleep(250);
    check('Space で録る・止める（動画は鳴り出さない）', !playing && (await focusText()) === '▶ 聞く', await focusText());
    await KEY.tab(); await KEY.enter(); await voiced(1); await sleep(200); check('Tab と Enter で「使う」→ 声が付く・フォーカスは「…」へ', !!(await line(1)).sound && (await focusText()) === 'セリフの操作', await focusText());
  });

  await step('M', '5 つの幅 × ライト／ダーク', async () => {
    await sample();
    // セリフを 14 個（10 個を超えると表はその場で送る）・表情 9 個・着替え 3 つ・録音 10 本
    await sx(`(st.commit({ ...p, cuts: p.cuts.map((c, i) => (i !== 1 ? c : { ...c, duration: 60, lines: Array.from({ length: 12 }, (_, k) => ({ ...c.lines[k % 2], id: 'lx' + k, start: k * 4, text: k === 3 ? 'とても長いセリフがここに入るので、表の中では途中で切れて、最後まで読めない事があります。' : c.lines[k % 2].text })), items: c.items.map((it, n) => (n ? it : { ...it, faces: Array.from({ length: 9 }, (_, k) => ({ id: 'f' + k, name: k === 2 ? 'とても長い名前の表情がここに入ります' : '表情 ' + (k + 1), start: k, duration: k === 4 ? 0.5 : null, fade: 0.2, face: { gazeX: 0.5 } })), skinKeys: [{ t: 1, skinId: 'skin2' }, { t: 2, skinId: null }, { t: 3, skinId: 'skin1' }] })) })) }, '用意'), 1)`);
    const many = Array.from({ length: 14 }, (_, i) => file(`録音${String(i + 1).padStart(2, '0')}${i === 2 ? '_とても長い名前のファイルをここに入れておきます' : ''}.wav`, wav(voice(Object.keys(READ)[i % 4], { seed: i }).pcm, 24000)));
    const id0 = await sx(`p.cuts[1].items[0].id`);
    for (const dark of [false, true]) for (const w of [375, 768, 1024, 1440, 1920]) {
      const tag = `${w}-${dark ? 'dark' : 'light'}`; const bad = [];
      const see = async (scope, name, keep) => { for (const x of await audit(scope)) bad.push(`${name}: ${x}`); if (await ev(`document.documentElement.scrollWidth > document.documentElement.clientWidth`)) bad.push(`${name}: 横に送れる`); if (keep) await shot(`M-${tag}-${name}`); };
      await setSize(w, 900, dark); await sleep(250);
      await sx(`(st.setView({ step: 3, cutId: p.cuts[1].id, pick: { kind: 'face', itemId: ${J(id0)}, id: 'f2' } }), 1)`); await sleep(250);
      if (!(await ev(`[...document.querySelectorAll('#scene-panel summary')].find((x) => x.checkVisibility() && x.textContent.trim() === '顔を細かく決める')?.parentElement.open`))) await push('顔を細かく決める', '#scene-panel summary');
      await ev(`document.querySelector('#scene-panel .se-chips[aria-label="表情の札"]').scrollIntoView({ block: 'start' }); true`); await sleep(100); await see('#scene-panel details[data-step="3"]', '表情', true);
      await sx(`(st.setView({ step: 4, pick: { kind: 'line', id: 'lx3' } }), 1)`); await sleep(250);
      if (!(await ev(`[...document.querySelectorAll('#scene-panel details')].find((x) => x.checkVisibility() && x.firstChild.textContent.trim() === '口の動かし方')?.open`))) await push('口の動かし方', '#scene-panel summary');
      await menu(`${card(3)}.querySelector('.ra-ibtn')`, 'マイクで録る…', 'セリフの操作'); await waitFor(byText('.sv-mic button', '● 録る'), 15000, 'マイクが開く'); await ev(`${card(3)}.scrollIntoView({ block: 'start' }); true`); await sleep(100); await see('#scene-panel details[data-step="4"]', 'セリフ', true);
      await push('● 録る', '.sv-mic button'); await sleep(2300); await push('■ 止める', '.sv-mic button'); await sleep(150); await see('.sv-mic', 'マイク'); await hit(`document.querySelector('.sv-mic .ra-ibtn')`, '閉じる');
      await openBulk(); await see('dialog.sv-bulk', '窓・空'); await give(many); await see('dialog.sv-bulk', '窓', true);
      const t = await ev(`(() => { const t = document.querySelector('.sv-table'); const r = [...t.querySelectorAll('.sv-row:not(.sv-headrow)')].filter((x) => { const a = x.getBoundingClientRect(), b = t.getBoundingClientRect(); return a.top >= b.top - 1 && a.bottom <= b.bottom + 1; }).length; const d = document.querySelector('dialog.sv-bulk').getBoundingClientRect(); return { seen: r, all: t.querySelectorAll('.sv-row:not(.sv-headrow)').length, scroll: t.scrollHeight > t.clientHeight, foot: document.querySelector('.sv-bulk .dialog-foot').getBoundingClientRect().bottom <= innerHeight, top: d.top >= 0 }; })()`);
      if (!t.scroll || t.all !== 14 || !t.foot || !t.top || (w >= 768 && t.seen !== 8)) bad.push(`表 ${J(t)}`);
      await KEY.esc(); await sleep(150);
      if (dark === false && w === 375) { await openBulk(); await give([many[0]]); await see('dialog.sv-bulk', '窓・切り分け', true); await KEY.esc(); await sleep(150); }
      check(`${w}px ${dark ? 'ダーク' : 'ライト'}: 重なり・はみ出し・切れた字・小さい押し所なし（表は ${t.seen} 行見えて送れる）`, bad.length === 0, bad.slice(0, 6).join(' / '));
    }
    await setSize(1440, 900);
  });

  await step('N', '① の音の一覧: 8 本を超えたら、その場で送る', async () => {
    await sample(); await openStep(1);
    const wavs = Array.from({ length: 12 }, (_, i) => file(`音${String(i + 1).padStart(2, '0')}${i === 2 ? '_とても長い名前のファイルをここに入れておきます' : ''}.wav`, wav(voice('はじめての動画', { seed: i }).pcm, 24000)));
    const addSounds = async (list) => { nextFiles = list; await push('＋ 音を足す'); await sleep(300); await idle(); await sleep(200); };
    const box = () => ev(`(() => { const b = document.querySelector('.sv-sounds'); const r = b.getBoundingClientRect(), P = document.getElementById('scene-panel').getBoundingClientRect(); const rows = [...b.children]; return { all: rows.length, seen: rows.filter((x) => { const a = x.getBoundingClientRect(); return a.top >= r.top - 1 && a.bottom <= r.bottom + 1; }).length, scroll: getComputedStyle(b).overflowY === 'auto' && b.scrollHeight > b.clientHeight + 1, side: getComputedStyle(b).overflowX !== 'visible' && b.scrollWidth > b.clientWidth, inside: r.left >= P.left - .5 && r.right <= P.right + .5 }; })()`);
    await addSounds(wavs.slice(0, 8)); const few = await box(); check('8 本までは、そのまま並ぶ', few.all === 8 && few.seen === 8 && !few.scroll && few.inside, J(few));
    await addSounds(wavs.slice(8));
    for (const [w, dark] of [[1440, false], [1024, true], [375, true]]) {
      await setSize(w, 900, dark); await sleep(250); await openStep(1); await ev(`document.querySelector('.sv-sounds').scrollIntoView({ block: 'center' }); true`); await sleep(100);
      const b = await box(); const bad = await audit('.sv-sounds'); check(`${w}px ${dark ? 'ダーク' : 'ライト'}: 12 本なら 8 本見えて、その場で送れる・右の欄からはみ出さない`, b.all === 12 && b.seen === 8 && b.scroll && !b.side && b.inside && !bad.length, J({ ...b, bad })); await shot(`N-${w}`);
      if (w > 860) { const put = `document.querySelectorAll('.sv-sounds .btn')`; const t = [await tip(`${put}[0]`, '置く'), await tip(`${put}[7]`, '置く')]; check(`${w}px: 「置く」の説明が、切れずに出る（いちばん上・いちばん下）`, t.every((x) => tipOk(x, '今の時刻に効果音として置く')), J(t.map((x) => x.box))); await shot(`N-${w}-tip`); }
    }
    await setSize(1440, 900);
  });

  // ---- 境目（前の手順に続かない。どれもサンプルから始める） ----
  const ask = async (text) => { await waitFor(`(document.querySelector('dialog.rig-confirm[open]')?.textContent ?? '').includes(${J(text)})`, 30000, `確かめの窓「${text}」`); return dialogText(); };
  const answer = async (t) => { await push(t, 'dialog.rig-confirm button'); await sleep(150); };
  const attachFile = async (i, path) => { nextFiles = [path]; await menu(`${card(i)}.querySelector('.ra-ibtn')`, '録音した声を付ける…', 'セリフの操作'); await sleep(300); };
  /** 口を手で直した事にする（用意）。n = 全部のカットを通した番号。 */
  const byHand = (n) => sx(`(st.commit({ ...p, cuts: p.cuts.map((c) => ({ ...c, lines: c.lines.map((l) => (l.id === p.cuts.flatMap((x) => x.lines)[${n}].id ? { ...l, mouthByHand: true, mouth: [{ t: 0, tag: 'closed', shape: 'n', level: 0 }, { t: 0.5, tag: 'open', shape: 'a', level: 1 }] } : l)) })) }, '口を直す'), 1)`).then(() => sleep(150));
  const kept = (l) => l.hand && l.mouth.length === 2;
  const soundIds = () => sx(`p.sounds.map((s) => s.id).join()`);

  await step('O', '手で直した口を、黙って消さない', async () => {
    await sample(); await pickCut(1); await openStep(4); await hit(`${card(0)}.querySelector('.se-when')`, 'セリフの時刻'); const T = Object.keys(READ);
    const one = file('take1.wav', wav(voice(T[1]).pcm, 24000)); const same = file('take2.wav', wav(voice(T[1], { seed: 9, who: 1 }).pcm, 24000));
    await byHand(1); const m0 = await mark();
    await attachFile(0, one); const q = await ask('手で直した口は消えます'); await shot('O-ask'); await answer('やめる'); await idle(); await sleep(150);
    check('ファイル: 長さの違う声は、付ける前に確かめる・やめると 1 つも変わらない', (await mark()) === m0, q);
    await attachFile(0, one); await ask('手で直した口は消えます'); await answer('付ける'); await voiced(1); await sleep(150);
    let l = await line(1); check('「付ける」なら、新しい声に合わせた口になる', !l.hand && shapes(l.mouth).length >= 3, `形 ${shapes(l.mouth)}・${l.mouth.length} 個`);
    // 録り直し: 長さが同じなら聞かない・前の録音は残らない
    await byHand(1); const s0 = await soundIds(); await attachFile(0, same); await waitFor(`${S}.store.project.sounds.map((s) => s.id).join() !== ${J(s0)} && !window.__am.scene.isBusy()`, 30000, '付け直し'); await sleep(150); l = await line(1);
    check('同じ長さで録り直した声は、聞かずに付いて、手で直した口が残る', !(await dialogText()) && kept(l));
    check('入れ替えた前の録音は、音の一覧に溜まらない', (await sx(`p.sounds.length`)) === 1, `${s0} → ${await soundIds()}`);
    // 声のエンジンで作る（1 つ・全部）
    await pickCut(2); await openStep(4); await byHand(3); const m1 = await mark(); srv.calls.voice = 0;
    await hit(`${card(0)}.querySelector('.btn')`, '声を作る'); const q1 = await ask('声の長さが変わると消えます'); await answer('やめる'); await idle();
    check('声を作る: 作る前に確かめる・やめると、エンジンにも頼まない', (await mark()) === m1 && srv.calls.voice === 0, q1);
    await push('全部のカットの声を作る'); const q2 = await ask('手で直した口が 1 個あります'); await answer('やめる'); check('全部のカットの声を作る時も、数を言って確かめる', (await mark()) === m1 && srv.calls.voice === 0, q2);
    // まとめて付ける
    await openBulk(); await give([file(`${T[3]}.wav`, wav(voice(T[3], { who: 1, speed: 0.8 }).pcm, 24000))]); await inBulk('付ける（1 個）'); const q3 = await ask('手で直した口が 1 個消えます'); await shot('O-bulk'); await answer('やめる');
    check('まとめて付ける: 付ける前に確かめる・やめると、表に戻る', (await mark()) === m1 && (await goText()) === '付ける（1 個）', q3);
    await inBulk('付ける（1 個）'); await ask('手で直した口が 1 個消えます'); await answer('付ける'); await waitFor(`!document.querySelector('dialog.sv-bulk')`, 60000, '付け終わる'); await sleep(150);
    l = await line(3); check('「付ける」なら、声と新しい口が付く', !!l.sound && !l.hand && shapes(l.mouth).length >= 3); await KEY.undo(); await sleep(150); check('元に戻す 1 回で、手で直した口に戻る', (await mark()) === m1);
    // 声の無いセリフの文を直して、長さが変わる: 口は文に合わせて替わるが、黙っては替わらない
    await hit(`${card(0)}.querySelector('textarea')`, 'セリフの文'); await press('End', 'End', 35, { ctrl: true }); await send('Input.insertText', { text: 'ぜひきいてね。' }); await sleep(200);
    check('文を直して長さが変わり、手で直した口が合わなくなったら、そう知らせる', !(await line(3)).hand && /手で直した口は、文に合わせた口に替わりました。元に戻すと戻ります/.test(await note()), await note()); await shot('O-text');
    await hit(`document.querySelector('#scene-panel details[data-step="4"] > summary .se-step-name') ?? document.querySelector('#scene-panel details[data-step="4"] > summary')`, '段の見出し'); await openStep(4); await KEY.undo(); await sleep(150); check('元に戻すと、手で直した口が戻る', kept(await line(3)) && (await mark()) === m1);
    // 口を作り直している間に、手で直した
    await pickCut(1); await openStep(4); await hit(`${card(0)}.querySelector('.se-when')`, 'セリフの時刻'); await sx(`(st.commit({ ...p, cuts: p.cuts.map((c) => ({ ...c, lines: c.lines.map(({ mouthByHand: _, ...l }) => l) })) }, '用意'), 1)`); await push('全部のカットの声を作る'); await voiced(3); await sleep(150);
    await push('口の動かし方', '#scene-panel summary'); await sleep(150); srv.wait = 900; await push('全部のセリフの口を作り直す'); await sleep(400); await byHand(2); await idle(); srv.wait = 0; await sleep(150);
    l = await line(2); check('口を作り直している間に手で直した口は、上書きしない・そう知らせる', kept(l) && /^2 個のセリフの口を作り直しました。途中で直した 1 個は、そのまま残しました/.test(await note()), await note()); await shot('O-left');
  });

  await step('P', 'まとめて付ける: 読めない物だけ・貼り付け・同じ文・途中の ×・無音・長すぎる声', async () => {
    await sample(); await pickCut(1); const T = Object.keys(READ); const before = await mark(); const focus = () => ev(`document.activeElement?.textContent`);
    await openBulk(); await give([file('bad.wav', Buffer.from('音ではない'))]);
    check('読めない物だけだった: 訳が出て、フォーカスは選ぶボタンへ戻る', /bad\.wav/.test(await ev(`document.querySelector('.sv-bulk .rig-err').textContent`)) && (await focus()) === 'ファイルを選ぶ…', await focus());
    // 貼り付け（この PC の貼り付けの中身は使わず、出来事だけを起こす）
    const b64 = wav(voice(T[0]).pcm, 24000).toString('base64');
    const pasteWav = () => ev(`(() => { const b = Uint8Array.from(atob(${J(b64)}), (c) => c.charCodeAt(0)); const t = new DataTransfer(); t.items.add(new File([b], 'paste.wav', { type: 'audio/wav' })); document.activeElement.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: t })); return true; })()`); await pasteWav();
    await sleep(400); await bulkIdle(); await sleep(600); check('窓を開いている間に貼った音は、この窓に入る（後ろの作品には入らない）', (await rowsNow())[0].file === 'paste' && (await mark()) === before, `${(await rowsNow())[0].file}・作品の音 ${await sx(`p.sounds.length`)} 個`); await KEY.esc(); await sleep(150);
    // 名前がセリフの文と同じ 1 本（文の中に、0.7 秒の間がある）
    const gap = say(phonesOf(T[2]).map(([p, d]) => [p, p === 'pau' ? 0.7 : d]), SPEAKERS[1], { rate: 24000, seed: 1, lead: 0.15 });
    await openBulk(); await give([file(`${T[2]}.wav`, wav(gap.pcm, 24000))]); let r = await rowsNow();
    check('名前がセリフの文と同じ 1 本は、中に間があっても切り分けず、そのセリフへ', J(r.map((x) => x.file)) === J(['付けない', '付けない', T[2], '付けない']) && r[2].why === '文が合う', r.map((x) => `${x.file}（${x.why}）`).join('・'));
    await flip('1 本を、間で切り分ける', '.sv-bulk'); await sleep(150); check('自分で切り分けにもできる', (await rowsNow()).filter((x) => x.why === '並びの順').length === 2); await KEY.esc(); await sleep(150);
    // 途中の ×（自分で選び直した後）: 確かめの窓を出している間に、付いてしまわない
    const abc = ['いち', 'に', 'さん'].map((n, i) => file(`${n}.wav`, wav(voice(T[i]).pcm, 24000)));
    await openBulk(); await give(abc); await choose(0, 'さん'); await hit(`document.querySelector('.sv-bulk .sv-x')`, '×'); await ask('選び直した割り当ては消えます'); await pasteWav(); await sleep(600); await answer('やめる'); await sleep(150);
    check('確かめの窓を出している間に貼った音は、入らない（下の表が変わらない）', (await rowsNow()).map((x) => x.file).join() === 'さん,に,いち,付けない' && (await goText()) === '付ける（3 個）', (await rowsNow()).map((x) => x.file).join('・')); srv.wait = 900; await inBulk('付ける（3 個）'); await sleep(400); await hit(`document.querySelector('.sv-bulk .sv-x')`, '×'); await ask('選び直した割り当ては消えます'); await sleep(3500); srv.wait = 0;
    check('付けている途中の × は、まず止める（確かめている間に付かない）', (await mark()) === before && !!(await dialogText())); await answer('やめる'); r = await rowsNow(); check('「やめる」なら、選び直した表に戻る', r[0].file === 'さん' && (await goText()) === '付ける（3 個）' && !(await ev(`!document.querySelector('.sv-bulk .sv-busy').hidden`)));
    await hit(`document.querySelector('.sv-bulk .sv-x')`, '×'); await answer('閉じる'); check('「閉じる」なら、1 つも変えずに閉じる', (await mark()) === before && !(await ev(`!!document.querySelector('dialog.sv-bulk')`)));
    // 無音の音と、130 秒の声
    const part = voice(T[1]).pcm; const long = new Float32Array(130 * 24000); for (let i = 0; i + part.length < long.length; i += part.length + 19200) long.set(part, i);
    await openBulk(); await give([file('1.wav', wav(new Float32Array(48000), 24000)), file('2.wav', wav(long, 24000)), file('3.wav', wav(voice(T[2]).pcm, 24000))]); await inBulk('付ける（3 個）'); await waitFor(`!document.querySelector('dialog.sv-bulk')`, 60000, '付け終わる'); await sleep(200);
    const said = await note(); await shot('P-notes'); const ls = await Promise.all([0, 1, 2].map(line)); const cut = await sx(`p.cuts[1].duration`);
    check('声の聞こえない音・カットに収まらない声を、付けた後に知らせる', /3 個のセリフに声を付けました/.test(said) && /声の聞こえない音が 1 個あり、その口は閉じたままです（1\.wav）/.test(said) && /カットに収まらないセリフが 1 個あります（1 つのカットは 120 秒・全部で 10 分まで）/.test(said), said);
    check('無音の口は閉じたまま・長い声のセリフとカットは 120 秒まで・その先の口は作らない', ls[0].mouth.every((k) => k.tag === 'closed') && ls[1].duration === 120 && cut === 120 && ls[1].mouth.at(-1).t <= 120, `口 ${ls[0].mouth.length}・${ls[1].mouth.length} 個（最後 ${ls[1].mouth.at(-1).t.toFixed(1)} 秒）・カット ${cut} 秒`);
    await KEY.undo(); await sleep(150); check('元に戻す 1 回で、全部戻る', (await mark()) === before);
    // 1 つだけ付ける時も、同じ事を知らせる
    await openStep(4); await attachFile(0, file('silent.wav', wav(new Float32Array(48000), 24000))); await voiced(1); await sleep(150); check('1 つだけの時: 無音', /声が聞こえなかったので、口は閉じたままです/.test(await note()), await note());
    await attachFile(1, file('130.wav', wav(long, 24000))); await voiced(2); await sleep(150); check('1 つだけの時: 長すぎる声', /カットに収まりません（1 つのカットは 120 秒・全部で 10 分まで）/.test(await note()), await note()); await shot('P-long');
    // 同じ文が 2 回出て、1 つ目にはもう声がある
    await sample(); await pickCut(1); await sx(`(st.commit({ ...p, cuts: p.cuts.map((c, i) => (i !== 1 ? c : { ...c, lines: c.lines.map((l) => ({ ...l, text: 'おはよう' })) })) }, '用意'), 1)`); await openStep(4); await attachFile(0, abc[0]); await voiced(1); await sleep(150);
    await openBulk(); await give([file('おはよう.wav', wav(voice(T[0]).pcm, 24000))]); await flip('声の無いセリフだけ', '.sv-bulk'); await sleep(150); r = await rowsNow();
    check('同じ文の 1 つ目に声があっても、「声の無いセリフだけ」なら、2 つ目に当たる', r.filter((x) => x.file === 'おはよう').length === 1 && r.find((x) => x.file === 'おはよう').text === 'おはよう', `${r.map((x) => `${x.text}: ${x.file}`).join('・')}・${await bulkSum()}`); await KEY.esc();
  });

  await step('Q', 'マイク: 再生を止める・途中で外れる・途中で別のセリフへ', async () => {
    const live = () => ev(`window.__mics.filter((t) => t.readyState === 'live').length`); const inBox = (t) => push(t, '.sv-mic button'); const has = (t) => ev(`!!${byText('.sv-mic button', t)}`);
    const openMic = async (i) => { await menu(`${card(i)}.querySelector('.ra-ibtn')`, 'マイクで録る…', 'セリフの操作'); await waitFor(byText('.sv-mic button', '● 録る'), 15000, 'マイクが開く'); };
    const playing = () => sx(`[st.view.playing, d.player.playing].join()`);
    await sample(); await pickCut(1); await openStep(4); const before = await mark();
    await ev(`document.activeElement?.blur(); true`); await KEY.space(); await sleep(400); const p0 = await playing(); await openMic(1); check('再生中に欄を開くと、動画の音を止める（録音に入らない）', p0 === 'true,true' && (await playing()) === 'false,false', `${p0} → ${await playing()}`);
    // 録っている途中で、別のセリフの「マイクで録る…」
    await inBox('● 録る'); await sleep(2600); await menu(`${card(0)}.querySelector('.ra-ibtn')`, 'マイクで録る…', 'セリフの操作'); await ask('まだ使っていません');
    check('録っている途中で、別のセリフを録ろうとすると、そこで止めて、捨ててよいか確かめる', (await live()) === 0); await answer('やめる'); check('「やめる」なら、そこまでの声が残る', await has('使う') && await ev(`document.querySelector('.sv-mic').parentElement === ${card(1)}`)); await shot('Q-kept');
    await menu(`${card(0)}.querySelector('.ra-ibtn')`, 'マイクで録る…', 'セリフの操作'); await ask('まだ使っていません'); await answer('捨てて録る'); await waitFor(byText('.sv-mic button', '● 録る'), 15000, 'マイクが開く'); check('「捨てて録る」なら、そのセリフの下に開く（欄は 1 つだけ）', await ev(`document.querySelectorAll('.sv-mic').length === 1 && document.querySelector('.sv-mic').parentElement === ${card(0)}`));
    // 録っている途中でマイクが外れる（機械が抜けた時と同じ知らせを起こす）
    await inBox('● 録る'); await sleep(3000); await ev(`window.__mics.at(-1).dispatchEvent(new Event('ended')); true`); await sleep(300); const said = await ev(`document.querySelector('.sv-mic .se-note').textContent`);
    check('録っている途中でマイクが外れても、そこまでの声が残る・マイクは放す', await has('使う') && (await live()) === 0 && /マイクが外れたので、そこまでの声で止めました/.test(said), said); await shot('Q-lost');
    check('ここまで、作品は変わっていない', (await mark()) === before); await inBox('使う'); await voiced(1); await sleep(150); const l = await line(1); check('その声を使える', shapes(l.mouth).length >= 3, `声 ${l.sound.duration.toFixed(2)} 秒・形 ${shapes(l.mouth)}`);
    // 許しを待っている間に離れる: 後から開いたマイクも、放す
    await ev(`(() => { const md = navigator.mediaDevices; const g = md.getUserMedia; window.__late = 0; md.getUserMedia = async (c) => { await new Promise((r) => setTimeout(r, 1200)); const s = await g(c); window.__late++; return s; }; return true; })()`);
    const ways = [['Esc', KEY.esc], ['別のセリフ', () => hit(`${card(1)}.querySelector('.se-when')`, '別のセリフ')], ['ほかの画面', () => press('0', 'Digit0', 48, { alt: true })]]; const seen = [];
    for (const [i, [name, go]] of ways.entries()) { await menu(`${card(0)}.querySelector('.ra-ibtn')`, 'マイクで録る…', 'セリフの操作'); await sleep(200); await go(); await waitFor(`window.__late === ${i + 1}`, 10000, '後から開く'); await sleep(600); seen.push(`${name}: 開いたまま ${await live()} 本`); }
    check('許しを待っている間に離れても、後から開いたマイクを放す', seen.every((x) => x.endsWith(' 0 本')), seen.join('・'));
  });

  await step('R', '表情: 前のカットから続く段の長さ・つまみを元の値へ戻して離す・口の動かし方', async () => {
    await sample(); await pickCut(1); await openStep(3); await push('アキ', '#scene-panel .se-item-name'); const f0 = await sx(`Math.round(p.cuts[0].duration * p.fps)`);
    await cursor(f0 + 15); await push('ジト目', '#scene-panel .se-chips[aria-label="表情の札"] button');
    await cursor(f0 + 60); await openStep(2); await push('ここで分ける'); await waitFor(`${S}.store.project.cuts.length === 4`, 5000, '分かれる'); await pickCut(2); await openStep(3); await push('アキ', '#scene-panel .se-item-name');
    const clip = () => sx(`p.cuts[2].items.find((x) => x.name === 'アキ').faces[0]`); const value = () => ev(`Number(${numberBox('続ける')}.value)`); const len = await sx(`p.cuts[2].duration`); const f1 = f0 + 60;
    await push('ジト目', '#scene-panel .sv-cues .se-item-name'); await sleep(150); await snap('続き', f1 + 30); const c0 = await clip();
    await push('秒で決める', '#scene-panel .seg button'); let c = await clip(); await snap('続き2', f1 + 30);
    check('前のカットから続く表情を「秒で決める」にしても、見えている所は同じ', c0.start < 0 && Math.abs(c.start + c.duration - len) < 0.05 && Math.abs((await value()) - len) < 0.06 && (await apart('続き', '続き2')) === 0, `始まり ${c.start.toFixed(2)}・長さ ${c.duration}・欄 ${await value()} 秒（カット ${len.toFixed(2)} 秒）`); await shot('R-lead');
    await type(numberBox('続ける'), '0.5', '続ける'); c = await clip(); await snap('短く', f1 + 6); await snap('短く後', f1 + 30); await sx(`(window.__plain = (p) => ({ ...p, cuts: p.cuts.map((x) => ({ ...x, items: x.items.map((i) => ({ ...i, faces: [] })) })) }), 1)`); await snap('素', f1 + 6, 'window.__plain(p)'); await snap('素後', f1 + 30, 'window.__plain(p)');
    check('0.5 秒と入れれば、このカットの頭から 0.5 秒だけ出る', Math.abs(c.start + c.duration - 0.5) < 0.04 && (await value()) === 0.5 && (await apart('短く', '素')) > 100 && (await apart('短く後', '素後')) === 0, `違う画素 0.2 秒 ${await apart('短く', '素')}・1 秒 ${await apart('短く後', '素後')}`);
    await type(numberBox('始まり'), '0.4', '始まり'); c = await clip(); check('始まりを動かしても、見えていた長さのまま', Math.abs(c.start - 0.4) < 0.04 && Math.abs(c.duration - 0.5) < 0.04, `${c.start.toFixed(2)} 秒から ${c.duration} 秒`);
    // つまみを引いて、元の値に戻して、欄の外で離す: 見るだけの状態が残らない（残ると、ほかの仕事が終わらなくなる）
    await push('顔を細かく決める', '#scene-panel summary'); await sleep(200); const m0 = await mark(); const s = await spot(slider('視線（横）'), '視線（横）'); const v = await ev(`(() => { const i = ${slider('視線（横）')}; return (i.value - i.min) / (i.max - i.min); })()`); const at = (k) => s.l + 8 + (s.w - 16) * k;
    await mouse('mouseMoved', at(v), s.y); await mouse('mousePressed', at(v), s.y); for (const [i, k] of [0.6, 0.8, 0.9, 0.7, v].entries()) { await mouse('mouseMoved', at(k), s.y + i * 30, { buttons: 1 }); await sleep(30); } const during = await sx(`st.previewing`); await mouse('mouseReleased', at(v), s.y + 120); await sleep(200);
    check('つまみを元の値に戻して離すと、何も変わらずに終わる', during === true && !(await sx(`st.previewing`)) && (await mark()) === m0);
    nextFiles = [file('se.wav', wav(voice('はじめての動画').pcm, 24000))]; await openStep(1); await push('＋ 音を足す'); await waitFor(`${S}.store.project.sounds.length === 1 && !window.__am.scene.isBusy()`, 15000, '音を足す仕事が終わる'); check('その後の仕事も終わる', true);
    // 「口の動かし方」は、作り直した後に直した文・足したセリフにも効く
    await openStep(4); await pickCut(3); await openStep(4); await hit(`${card(0)}.querySelector('.se-when')`, 'セリフの時刻'); await push('口の動かし方', '#scene-panel summary'); await sleep(150); await flip('あいうえおの形を使う'); await push('全部のセリフの口を作り直す'); await sleep(300); await idle(); await sleep(150);
    const last = () => sx(`p.cuts[3].lines.map((l) => l.mouth)`); const a = await last(); await hit(`${card(0)}.querySelector('textarea')`, 'セリフの文'); await press('End', 'End', 35, { ctrl: true }); await send('Input.insertText', { text: 'ね' }); await sleep(200); const b = await last(); await push('＋ ハル のセリフ'); await sleep(200); await send('Input.insertText', { text: 'こんにちは' }); await sleep(200); const e = await last();
    check('形を使わない作品では、直した文・足したセリフの口も、開きと閉じだけ', shapes(a[0]) === '' && shapes(b[0]) === '' && b[0].length > 2 && e.length === 2 && e.every((m) => shapes(m) === '' && m.length > 2), `作り直した後 [${shapes(a[0])}]・文を直した後 [${shapes(b[0])}]・足した後 ${e.map((m) => `[${shapes(m)}]`).join('')}`);
  });

  await step('S', 'エンジンも AI サーバも無い: ファイル・マイク・文字だけ・まとめて／古い作品の口は、作り直すまでそのまま', async () => {
    const { oldMouths } = await import(new URL('../tests/scene-old-mouth.ts', import.meta.url).href); const T = Object.keys(READ); const mouths = () => sx(`p.cuts.flatMap((c) => c.lines.map((l) => l.mouth))`);
    // 古い作品 = 口に形が無く、「口の動かし方」も無い。声の無い 3 個は前の作り方の口・声のある 1 個は開くと閉じるだけの口にして、保存して開き直す
    await sample(); await pickCut(1); await openStep(4); await attachFile(0, file('old.wav', wav(voice(T[1]).pcm, 24000))); await voiced(1); await sleep(150);
    const old = oldMouths({ cuts: await sx(`p.cuts.map((c) => ({ lines: c.lines }))`) }).cuts.map((c) => c.lines.map((l) => (l.soundId ? [{ t: 0, tag: 'closed' }, { t: 0.2, tag: 'open' }, { t: 1, tag: 'closed' }] : l.mouth)));
    await sx(`(st.commit({ ...p, cuts: p.cuts.map((c, i) => ({ ...c, lines: c.lines.map((l, k) => ({ ...l, mouth: ${J(old)}[i][k] })) })) }, '用意'), 1)`); await ev(`document.activeElement?.blur(); window.__dl = null; true`); await KEY.save(); const path = file('古い作品.amscene', (await downloaded(60000)).buf);
    await open(); await press('-', 'Minus', 189, { alt: true }); await waitFor(`document.getElementById('app').dataset.ws === 'scene' && !!window.__am.scene`, 15000, '11 が開く'); await sleep(300);
    await ev(`localStorage.setItem('assetmaker.aiUrl', 'http://127.0.0.1:${await freePort()}'); true`); // ここから先は、つないでも誰もいない
    nextFiles = [path]; await menu(`document.querySelector('#scene-panel .rig-more')`, '作品を開く…（Ctrl+O）', '作品の操作'); await waitFor(`${S}.store.project.cuts.length === 3`, 30000, '開く'); await idle(); await sleep(400);
    check('古い作品を開いても、口は前のまま（形は付かない）', J(await mouths()) === J(old.flat()) && (await sx(`p.lips ?? null`)) === null, `口 ${old.flat().map((m) => m.length).join('・')} 個`);
    // ファイル
    await pickCut(1); await openStep(4); let t0 = Date.now(); await attachFile(1, file('take.wav', wav(voice(T[2]).pcm, 24000))); await voiced(2); t0 = Date.now() - t0; await hit(`${card(1)}.querySelector('.se-when')`, 'セリフの時刻'); await sleep(150); let l = await line(2);
    check('録音した声: 声の音だけから、形の付いた口', shapes(l.mouth).length >= 3 && (await how()) === '声の音だけから作りました', `${t0} ミリ秒・形 ${shapes(l.mouth)}・${await how()}`);
    // マイク
    await pickCut(2); await openStep(4); await menu(`${card(0)}.querySelector('.ra-ibtn')`, 'マイクで録る…', 'セリフの操作'); await waitFor(byText('.sv-mic button', '● 録る'), 15000, 'マイクが開く'); await push('● 録る', '.sv-mic button'); await sleep(3200); await push('■ 止める', '.sv-mic button'); await sleep(200); await push('使う', '.sv-mic button'); await voiced(3); await sleep(150); l = await line(3);
    check('マイクで録った声: 形の付いた口', shapes(l.mouth).length >= 3, `声 ${l.sound.duration.toFixed(2)} 秒・形 ${shapes(l.mouth)}`);
    check('声を付けていないセリフの口は、まだ前のまま', J((await mouths()).slice(0, 2)) === J(old.flat().slice(0, 2)));
    // 文字だけ
    await push('＋ ハル のセリフ'); await sleep(200); await send('Input.insertText', { text: 'こんにちは、げんきですか' }); await sleep(250); l = await line(4); check('文字だけのセリフ: 文に合わせた、形の付いた口', !l.sound && shapes(l.mouth).length >= 3 && /声がまだ無い/.test(await how()), `形 ${shapes(l.mouth)}・${await how()}`);
    // 作り直す
    await push('口の動かし方', '#scene-panel summary'); await sleep(150); await push('全部のセリフの口を作り直す'); await sleep(300); await idle(); await sleep(150); l = await line(1); check('「全部のセリフの口を作り直す」で、古い口が新しくなる', shapes(l.mouth).length >= 3 && !l.hand, `形 ${shapes(l.mouth)}・${await note()}`);
    // まとめて
    t0 = Date.now(); await openBulk(); await give([0, 1].map((i) => file(`${T[i]}.wav`, wav(voice(T[i], { who: 1 }).pcm, 24000)))); await inBulk('付ける（2 個）'); await waitFor(`!document.querySelector('dialog.sv-bulk')`, 60000, '付け終わる'); await sleep(200); const two = [await line(0), await line(1)];
    check('まとめて付ける: 形の付いた口', two.every((x) => !!x.sound && shapes(x.mouth).length >= 3), `${Date.now() - t0} ミリ秒・形 ${two.map((x) => shapes(x.mouth)).join(' / ')}`);
    // 声を作るのだけは、できない。訳と、次にする事を言う
    const m0 = await mark(); await hit(`${card(1)}.querySelector('.btn')`, '声を作る'); await waitFor(`/接続できません/.test(document.getElementById('toast').textContent)`, 20000, '訳が出る'); check('「声を作る」は、つながらない訳と、次にする事を言う', (await mark()) === m0 && /ai-server を起こしてください/.test(await note()), await note()); await shot('S-none');
  });

  await step('T', '口の塊をマウスで選んでいる間も、右の欄は、その口のセリフを選んでいる時と同じ', async () => {
    const T = Object.keys(READ); await sample(); await pickCut(1); await openStep(4); await attachFile(0, file('アキ.wav', wav(voice(T[1]).pcm, 24000))); await voiced(1); await attachFile(1, file('ハル.wav', wav(voice(T[2], { who: 1 }).pcm, 24000))); await voiced(2); await sleep(200);
    await hit(`${card(1)}.querySelector('.se-when')`, '2 つ目のセリフの時刻'); await push('口を直す'); await sleep(300);
    const id = (await line(2)).id; const field = (label) => ev(`${numberBox(label)}?.value ?? null`); const panel = async () => ({ on: await ev(`[...document.querySelectorAll('#scene-panel .se-line')].map((x) => x.classList.contains('on'))`), head: await ev(`[...document.querySelectorAll('#scene-panel .se-h')].some((x) => x.checkVisibility() && x.textContent.startsWith('選んでいるセリフ'))`), start: await field('始まり'), long: await field('長さ'), off: await ev(`['口を直す', '口を作り直す', '全部のセリフの口を作り直す'].filter((t) => { const b = [...document.querySelectorAll('#scene-panel button')].find((x) => x.textContent.trim() === t && (x.checkVisibility() || t.startsWith('全部'))); return !b || b.disabled; })`), how: await how() });
    const asLine = await panel(); const wide = await ev(`(() => { const xs = [...document.querySelectorAll('.st-k-mouth')].map((x, i) => ({ i, w: x.getBoundingClientRect().width })); return xs.sort((a, b) => b.w - a.w)[0].i; })()`);
    await hit(q1('.st-k-mouth', wide), '口の塊'); await sleep(250); const k = await pick(); const asMouth = await panel(); await shot('T-mouth');
    check('口の塊を押すと、口を選ぶ（そのセリフの口）', k.kind === 'mouth' && k.lineId === id, J(k));
    check('右の欄は、セリフを選んでいる時と同じ（そのセリフだけが選ばれ・欄が開き・時刻と長さが出て・ボタンが押せる）', J(asMouth) === J(asLine) && J(asMouth.on) === J([false, true]) && asMouth.head && !asMouth.off.length && Number(asMouth.start) === Math.round((await line(2)).start * 10) / 10, `口: ${J(asMouth)}`);
    // そのまま右の欄を使う: 効くのは、その口のセリフだけ
    const was = [await line(1), await line(2)]; const vol = () => sx(`p.cuts[1].lines.map((l) => l.volume)`); await ev(`${slider('声の大きさ')}.focus()`); await KEY.left(); await sleep(200);
    check('「声の大きさ」は、その口のセリフに効く・口は選んだまま', (await vol())[0] === 1 && (await vol())[1] < 1 && (await pick()).kind === 'mouth', J(await vol())); await KEY.undo(); await sleep(150);
    await sx(`(st.commit({ ...p, cuts: p.cuts.map((c) => ({ ...c, lines: c.lines.map((l) => (l.id === ${J(id)} ? { ...l, mouthByHand: true, mouth: [{ t: 0, tag: 'closed', shape: 'n', level: 0 }, { t: 0.5, tag: 'open', shape: 'a', level: 1 }] } : l)) })) }, '用意'), st.setView({ pick: { kind: 'mouth', lineId: ${J(id)}, i: 1 } }), 1)`); await sleep(250);
    await push('口を作り直す'); await sleep(150); const asked = await dialogText(); await push('作り直す', 'dialog.rig-confirm button'); await sleep(300); await idle(); await sleep(200); const now = [await line(1), await line(2)];
    check('「口を作り直す」は、その口のセリフの口を作り直す・ほかのセリフは変わらない', /手で直した口は消えます/.test(asked ?? '') && !now[1].hand && J(now[1].mouth) === J(was[1].mouth) && J(now[0]) === J(was[0]), `${asked}・口 ${now[1].mouth.length} 個`);
  });

  await step('U', 'まとめて付ける: 長い録音で 1 つ手で決めても、ほかの行がずれない', async () => {
    // 1 行目・2 行目（短いひとこと）・3 行目（途中に長い間がある）だけの録音。4 行目は録っていない
    const T = Object.keys(READ); await sample(); await pickCut(1); const before = await mark(); const [a, c, d] = [0, 2, 3].map((i) => voice(T[i], { lead: 0, seed: i + 3 })); const b = say([['y', 0.06], ['a', 0.2], ['a', 0.2]], SPEAKERS[0], { rate: 24000, seed: 9, lead: 0 });
    const names = async () => (await rowsNow()).map((x) => x.file); await openBulk(); await give([file('間が長い.wav', wav(joined([a, b, c, d], [0.45, 0.45, 1.8]), 24000))]); const auto = await names();
    check('（用意）4 つに分かれて、上から順に当たる', auto.length === 4 && new Set(auto).size === 4 && !auto.includes('付けない'), auto.join('・'));
    await choose(1, '付けない'); await choose(1, auto[1]); let r = await rowsNow();
    check('2 行目を手で決めても、ほかの行は動かない', J(r.map((x) => x.file)) === J(auto) && r[1].why === '自分で選んだ' && r[2].why === '並びの順', r.map((x) => `${x.file}（${x.why}）`).join('・'));
    await menu(`${row(3)}.querySelector('.ra-ibtn')`, 'このセリフは録っていない（下の音を 1 つずつ下へ）', '行の操作'); await sleep(200); r = await rowsNow(); await shot('U-hand');
    const joinedName = `${auto[2].split('〜')[0]}〜${auto[3].split('〜')[1]}`;
    check('録っていないセリフを飛ばすと、手で決めた行の後ろは、間をはさんだ 2 つをつないだ音（ずれない・余りも出ない）', J(r.map((x) => x.file)) === J([auto[0], auto[1], joinedName, '付けない']) && /使っていない音 0 個/.test(await bulkSum()), `${r.map((x) => x.file).join('・')}・${await bulkSum()}`);
    await ev(`document.querySelector('.sv-bulk .sv-cut input[type=range]').focus()`); await KEY.right(); await sleep(250); const moved = await names(); await KEY.left(); await sleep(250); check('つまみを動かしても、手で決めた行は戻らない', moved[1] === auto[1] && (await names())[1] === auto[1], moved.join('・'));
    await inBulk('付ける（3 個）'); await waitFor(`!document.querySelector('dialog.sv-bulk')`, 60000, '付け終わる'); await sleep(200); const ls = await Promise.all([0, 1, 2, 3].map(line)); const want = [a.duration, b.duration, c.duration + 1.8 + d.duration];
    check('付いた声の長さも、そのとおり', want.every((x, i) => ls[i].sound && Math.abs(ls[i].sound.duration - x) < 0.35) && !ls[3].sound, ls.map((l, i) => `${l.sound ? l.sound.duration.toFixed(2) : 'なし'}${want[i] ? `（元 ${want[i].toFixed(2)}）` : ''}`).join('・'));
    await KEY.undo(); await sleep(150); check('元に戻す 1 回で、全部戻る', (await mark()) === before);
  });

  // ---- 台本・重なり・話す人（docs/assetmaker/pro-contract.md §12.5〜12.8） ----
  const TALK = ['アキ「やあ、ここが新しいスタジオだよ。」', 'ハル「すごい！もう動いてるね。」', 'アキ「つぎはきみのキャラで作ってみて。」'];
  const looks = () => sx(`p.cuts.map((c) => c.items.map((i) => i.name + '=' + (p.cast.find((m) => m.id === i.castId).character.skins.find((s) => s.id === i.skinId)?.name ?? '今の見た目')).join('・'))`);
  const lap = () => ev(`(() => { const n = document.querySelector('#scene-panel .sv-lapnote'); return n && n.checkVisibility() ? n.textContent : ''; })()`);
  const spans = () => sx(`p.cuts.flatMap((c) => c.lines.map((l, i) => { const s = p.sounds.find((x) => x.id === l.soundId); return { from: l.start, to: l.start + (s?.duration ?? 0), next: c.lines[i + 1]?.start ?? null }; }))`);
  const crossed = (xs) => xs.filter((x) => x.next !== null && x.to > x.next).length;
  const openScript = async () => { await openStep(1); if (!(await ev(`!!document.querySelector('#scene-panel .se-script')?.checkVisibility()`))) await push('台本からカットを作る', '#scene-panel summary'); await sleep(150); };
  const putScript = async (t) => { await openScript(); await hit(`document.querySelector('.se-script')`, '台本の欄'); await press('a', 'KeyA', 65, { ctrl: true }); await send('Input.insertText', { text: t }); await sleep(450); };
  /** 用意: まっさらな作品で、台本を「場面ごと」のカットにする。 */
  const fromScript = async () => { await open(); await press('-', 'Minus', 189, { alt: true }); await waitFor(`document.getElementById('app').dataset.ws === 'scene' && !!window.__am.scene`, 15000, '11 が開く'); await sleep(300); await putScript(TALK.join('\n')); await push('場面ごと', '#scene-panel .seg button'); await push('カットを作る'); await sleep(500); };

  await step('V', '台本 → 声を作る（遅い話し方）→ 重なりを知らせる → 後ろへずらす', async () => {
    await fromScript();
    check('まっさらな作品なら、頭に空のカットが残らない・2 人は色違い', (await sx(`p.cuts.map((c) => c.lines.length).join()`)) === '3' && J(await looks()) === J(['アキ=今の見た目・ハル=色違い']), J(await looks()));
    await openStep(4); await hit(`${card(0)}.querySelector('.se-when')`, 'セリフの時刻'); if (await ev(`!!(${byText('#scene-panel button', '声のエンジンを探す')})`)) { await push('声のエンジンを探す'); await sleep(500); }
    for (const i of [0, 1]) { await hit(`${card(i)}.querySelector('.se-when')`, 'セリフの時刻'); await sleep(150); await ev(`${slider('話す速さ')}.focus(); true`); for (let k = 0; k < 10; k++) await KEY.left(); await sleep(150); }
    check('重なっていない間は、重なりの行は出ない', (await lap()) === ''); const starts = J(await sx(`p.cuts[0].lines.map((l) => l.start)`)); const cutLen = await sx(`p.cuts[0].duration`);
    await push('全部のカットの声を作る'); await waitFor(`${S}.store.project.cuts[0].lines.every((l) => l.soundId)`, 60000, '3 個に声'); await idle(); await sleep(250); const s0 = await spans(); const said = await note();
    check('「声を作る」の知らせで、重なった数を言う', crossed(s0) === 2 && /声を 3 個作りました。声が長くて、次のセリフに重なった所が 2 か所あります。タイムラインでずらせます/.test(said), `${said}・${J(s0)}`);
    check('セリフの欄に「声の重なり 2 か所」と出る・黙って動かしてはいない', (await lap()) === '声の重なり 2 か所' && J(await sx(`p.cuts[0].lines.map((l) => l.start)`)) === starts, await lap());
    await waitFor(`document.getElementById('toast').hidden`, 15000, '知らせが消える'); // 375 幅では、知らせが欄の下の端に重なる
    for (const w of [375, 1440]) for (const dark of [false, true]) {
      await setSize(w, 900, dark); await sleep(350); await spot(byText('#scene-panel button', '後ろへずらす'), '後ろへずらす'); const bad = await audit('#scene-panel :has(> .se-row > .sv-lapnote)');
      const line1 = await ev(`(() => { const n = document.querySelector('.sv-lapnote'), b = (${byText('#scene-panel button', '後ろへずらす')}); const r = document.createRange(); r.selectNodeContents(n); const a = n.getBoundingClientRect(), c = b.getBoundingClientRect(); return { rows: new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size, side: Math.abs(a.top + a.height / 2 - c.top - c.height / 2) < 2 }; })()`);
      check(`@${w}${dark ? ' 暗' : ''} 重なりの行: 1 行に収まる・崩れない`, !bad.length && line1.rows === 1 && line1.side, J([bad, line1])); await shot(`V-lap-${w}${dark ? '-dark' : ''}`);
    }
    await setSize(1440, 900); await sleep(300); const before = await mark();
    await push('後ろへずらす'); await sleep(250); const s1 = await spans();
    check('押すと、声の重なりが無くなる・頭のセリフは動かない・カットが伸びる', crossed(s1) === 0 && s1[0].from === s0[0].from && s1[1].from >= s1[0].to + 0.15 - 1e-6 && (await sx(`p.cuts[0].duration`)) > cutLen && (await sx(`p.cuts[0].lines.every((l) => l.start + l.duration <= p.cuts[0].duration + 1e-6)`)), J(s1));
    check('行は消える・何をしたかを言う・フォーカスは、ずらした初めのセリフへ', (await lap()) === '' && /セリフを 2 個、後ろへずらしました。カットも伸ばしました/.test(await note()) && await ev(`document.activeElement === ${card(1)}.querySelector('.se-when')`), await note()); await shot('V-pushed');
    const after = await mark(); await KEY.undo(); await sleep(150); check('元に戻す 1 回', (await mark()) === before && (await lap()) === '声の重なり 2 か所'); await KEY.redo(); await sleep(150); check('やり直す 1 回', (await mark()) === after);
    // 1 つずつの録音
    const attachOne = async (i, buf) => { nextFiles = [file(`v${i}.wav`, buf)]; await menu(`${card(i)}.querySelector('.ra-ibtn')`, '録音した声を付ける…', 'セリフの操作'); await sleep(400); await idle(); await sleep(200); };
    await attachOne(0, wav(joined([voice('つぎはきみのキャラで作ってみて。', { speed: 0.4 })], [0.3]), 24000));
    check('録音を 1 つずつ付けた時も、増えた分だけ知らせる', (await lap()) === '声の重なり 1 か所' && /次のセリフに重なった所が 1 か所あります/.test(await note()), await note());
    await ev(`document.getElementById('toast').textContent = ''; true`); await attachOne(2, wav(voice('すごい！もう動いてるね。').pcm, 24000)); check('重なりが増えない時は、言わない', !/重なった所/.test(await note()) && (await lap()) === '声の重なり 1 か所', await note());
    await KEY.undo(); await KEY.undo(); await sleep(150);
  });

  await step('W', 'セリフを、その人の居ないカットへ引いて、引き戻す', async () => {
    await fromScript(); await openStep(2); await push('＋ カット'); await sleep(300); await openStep(4); const L = `p.cuts.flatMap((c, i) => c.lines.map((l) => ({ ...l, cut: i }))).find((l) => l.text.startsWith('すごい'))`; const was = await sx(L);
    /** セリフの塊の頭を、i 番目のカットの中（端から 0.5 秒）へ引く。 */
    const pull = async (i) => { const f = `[...document.querySelectorAll('.st-k-line')].find((x) => x.textContent.includes('すごい'))`; await ev(`(${f}).scrollIntoView({ block: 'center' })`); await sleep(150); const a = await ev(`(() => { const r = (${f}).getBoundingClientRect(); const c = document.querySelectorAll('.st-k-cut')[${i}]; const q = c.getBoundingClientRect(); const z = (q.width + 1) / ${S}.store.project.cuts[${i}].duration; return { l: r.left, y: r.top + r.height / 2, to: q.left + z * 0.5 }; })()`);
      await mouse('mouseMoved', a.l + 6, a.y); await mouse('mousePressed', a.l + 6, a.y); for (let k = 1; k <= 8; k++) { await mouse('mouseMoved', a.l + 6 + ((a.to - a.l) * k) / 8, a.y, { buttons: 1 }); await sleep(25); } await mouse('mouseReleased', a.to + 6, a.y); await sleep(300); };
    /** 口をずっと閉じた作品と比べて、絵の違うコマの数（そのセリフの間を、とびとびに）。 */
    const moving = async () => { const l = await sx(L); const f0 = await sx(`p.cuts.slice(0, ${l.cut}).reduce((n, c) => n + Math.round(c.duration * p.fps), 0)`); let n = 0; for (const k of [0.2, 0.35, 0.5, 0.65, 0.8]) { const f = Math.round(f0 + (l.start + l.duration * k) * 30); await snap('w1', f); await snap('w2', f, `({ ...p, cuts: p.cuts.map((c) => ({ ...c, lines: c.lines.map((l) => ({ ...l, mouth: [{ t: 0, tag: 'closed', shape: 'n', level: 0 }] })) })) })`); if ((await apart('w1', 'w2')) > 10) n++; } return n; };
    const m0 = await moving(); const before = await mark(); await pull(1); const out = await sx(L); const said = await note(); await shot('W-away');
    check('居ないカットへ移すと、話す人が外れて、訳と戻し方を知らせる・出す名前は残る', out.cut === 1 && out.actorId === null && out.speaker === 'ハル' && said === 'このカットに「ハル」が居ないので、口は動きません。「ハル」を置くと、また話します', `${said}・${J([out.cut, out.actorId, out.away])}`);
    await KEY.undo(); await sleep(150); check('移したのは、元に戻す 1 回', (await mark()) === before); await KEY.redo(); await sleep(150);
    await pull(0); const back = await sx(L); check('引き戻すと、話す人に戻って、口がまた動く', back.cut === 0 && back.actorId === was.actorId && !('away' in back) && m0 > 0 && (await moving()) > 0, `口の動くコマ ${m0} → ${await moving()}（5 つのうち）`);
    // 居ないカットに、その人を置く
    await pull(1); await openStep(1); await hit(`[...[...document.querySelectorAll('#scene-panel .se-asset')].find((x) => x.textContent.includes('ハル')).querySelectorAll('button')].find((b) => b.textContent.trim() === '置く')`, 'ハルを置く'); await sleep(250); const put = await sx(L);
    check('その人を置くと、また話す', put.cut === 1 && put.actorId === (await sx(`p.cuts[1].items[0].id`)) && !('away' in put) && (await moving()) > 0);
    // 人が居たまま移した時は、何も言わない
    await ev(`document.getElementById('toast').textContent = ''; true`); await pull(0); check('その人の居るカットへ移した時は、何も言わない', (await sx(L)).cut === 0 && !/口は動きません/.test(await note()), await note());
  });

  await step('X', '台本を直して作り直す（色違いのまま）→ 名前を変える', async () => {
    await fromScript(); await putScript([...TALK, 'ハル「はじめての動画」'].join('\n')); await flip('今あるカットを全部消して作り直す'); await push('カットを作る'); await sleep(500);
    check('作り直しても、2 人目は色違いのまま', J(await looks()) === J(['アキ=今の見た目・ハル=色違い']) && (await sx(`p.cuts[0].lines.length`)) === 4, J(await looks())); await shot('X-again');
    await flip('今あるカットを全部消して作り直す'); await push('カットを作る'); await sleep(500); check('後ろに足しても、色違いのまま', J(await looks()) === J(Array(2).fill('アキ=今の見た目・ハル=色違い')), J(await looks()));
    const names = () => sx(`({ cast: p.cast.map((m) => m.name), items: p.cuts.flatMap((c) => c.items.map((i) => i.name)), lines: p.cuts.flatMap((c) => c.lines.map((l) => l.speaker)) })`);
    // 1 つだけ手で書き替えてから、①で名前を変える
    await sx(`(st.setView({ cutId: p.cuts[0].id, pick: { kind: 'line', id: p.cuts[0].lines[2].id }, step: 4 }), 1)`); await sleep(250); await type(`[...document.querySelectorAll('#scene-panel input[aria-label="字幕に出す名前"]')].find((x) => x.checkVisibility())`, 'アキ（小声）', '字幕に出す名前');
    const m1 = await mark(); await openStep(1); await menu(`[...document.querySelectorAll('#scene-panel .se-asset')].find((x) => x.textContent.includes('アキ')).querySelector('.ra-ibtn')`, '名前を変える', 'アキの操作'); await sleep(150); await press('a', 'KeyA', 65, { ctrl: true }); await send('Input.insertText', { text: 'ユイ' }); await KEY.enter(); await sleep(250); const n = await names();
    check('①で名前を変えると、置いた人・セリフの名前も変わる・手で書き替えた名前は残る', J(n.cast) === J(['ユイ', 'ハル']) && n.items.join() === 'ユイ,ハル,ユイ,ハル' && n.lines.join() === 'ユイ,ハル,アキ（小声）,ハル,ユイ,ハル,ユイ,ハル', J(n));
    await openStep(4); check('タイムラインの見出しと、話す人の並びも新しい名前', (await ev(`[...document.querySelectorAll('.st-labbtn')].map((x) => x.textContent).join()`)).includes('ユイ') && (await ev(`${card(0)}.querySelector('select').selectedOptions[0].textContent`)) === 'ユイ' && await ev(`[...document.querySelectorAll('.st-k-line')].some((x) => x.textContent.startsWith('ユイ'))`)); await shot('X-renamed');
    await KEY.undo(); await sleep(150); check('名前は、元に戻す 1 回', (await mark()) === m1);
    // 自分のキャラを、違う名前の人に当てる
    await putScript('先輩「やあ、ここが新しいスタジオだよ。」'); await ev(`(() => { const s = document.querySelector('.se-castrow select'); s.value = [...s.options].find((o) => o.textContent === 'アキ').value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); await push('カットを作る'); await sleep(500);
    check('自分のキャラを当てても、セリフの名前は台本に書いた名前', (await sx(`p.cuts.at(-1).lines[0].speaker + '/' + p.cuts.at(-1).items[0].name`)) === '先輩/アキ', await sx(`p.cuts.at(-1).lines[0].speaker`));
  });

  /** セリフの欄を開いて、声のエンジンを探す。 */
  const engine = async () => { await openStep(4); await hit(`${card(0)}.querySelector('.se-when')`, 'セリフの時刻'); await sleep(150); if (await ev(`!!(${byText('#scene-panel button', '声のエンジンを探す')})`)) { await push('声のエンジンを探す'); await sleep(500); } };
  /** 話す人の在るセリフごとに、話している間のカメラ（話し始めて 0.1 秒後）が、その人に寄っているか・引きか・ほかの人か。 */
  const shotsNow = () => sx(`p.cuts.flatMap((c) => c.lines.map((l) => { const k = c.camera.filter((x) => x.t <= l.start + 0.1).at(-1) ?? c.camera[0]; const near = c.items.find((i) => k.zoom > 1.2 && Math.abs(i.keys[0].x - k.x) < 0.02); return { who: l.speaker, cam: near ? near.name : '引き', t: k.t, start: l.start }; }))`);
  await step('AA', 'NA・SE・BGM を混ぜた台本 → 作る → 声 → 後ろへずらす → カメラが話す人に合う', async () => {
    await open(); await press('-', 'Minus', 189, { alt: true }); await waitFor(`document.getElementById('app').dataset.ws === 'scene' && !!window.__am.scene`, 15000, '11 が開く'); await sleep(300);
    const read = async () => [await ev(`[...document.querySelectorAll('.se-castrow')].map((x) => x.querySelector('.se-ell').textContent).join()`), await ev(`[...document.querySelectorAll('#scene-panel .se-note')].map((x) => x.textContent).find((t) => t.startsWith('場面 '))`)].join('・');
    await putScript(['アキ：彼は「はい」と言った。', 'SE（ドアの音）', 'SE ドアの音', 'SE1：足音', 'ナレーション：彼女は「いいえ」と言った。', '音がする。'].join('\n')); const mixed = await read();
    check('「アキ：彼は「はい」と…」はアキのセリフ・かっこ、空白、番号の付いた SE はト書き', mixed === 'アキ・場面 1・セリフ 3・使わないト書き 3', mixed); await shot('AA-colon');
    await putScript(['NA：ある日の朝。', TALK[0], 'SE：ドアの音', TALK[1], 'BGM：明るい曲', TALK[2], 'ＳＥ「足音」'].join('\n'));
    const cast = await ev(`[...document.querySelectorAll('.se-castrow')].map((x) => x.querySelector('.se-ell').textContent).join()`); const tally = await ev(`[...document.querySelectorAll('#scene-panel .se-note')].map((x) => x.textContent).find((t) => t.startsWith('場面 '))`);
    check('NA・SE・BGM は、話す人に出ない・SE と BGM はト書きの数に入る', cast === 'アキ,ハル' && tally === '場面 1・セリフ 4・使わないト書き 3', `${cast}・${tally}`); await shot('AA-script');
    await push('場面ごと', '#scene-panel .seg button'); await push('カットを作る'); await sleep(500);
    check('人形は 2 人だけ・NA はナレーション', (await sx(`p.cast.map((m) => m.name).join()`)) === 'アキ,ハル' && (await sx(`p.cuts[0].lines.map((l) => l.speaker + (l.actorId ? '' : '-')).join()`)) === '-,アキ,ハル,アキ', await sx(`p.cuts[0].lines.map((l) => l.speaker + (l.actorId ? '' : '-')).join()`));
    const made = await shotsNow(); check('（用意）2 つ目と 3 つ目のセリフは、話す人に寄る', made[1].cam === 'アキ' && made[2].cam === 'ハル', J(made));
    await engine(); await hit(`${card(1)}.querySelector('.se-when')`, 'セリフの時刻'); await sleep(150); await ev(`${slider('話す速さ')}.focus(); true`); for (let k = 0; k < 10; k++) await KEY.left(); await sleep(150);
    // 手で別の時刻に置いたカメラのキー（動かないのを見る）
    await sx(`(st.commit({ ...p, cuts: p.cuts.map((c) => ({ ...c, camera: [...c.camera, { t: 1, x: 0.5, y: 0.5, zoom: 1.1, rot: 0, ease: 'step' }].sort((a, b) => a.t - b.t) })) }, '手のキー'), 1)`);
    await push('全部のカットの声を作る'); await waitFor(`${S}.store.project.cuts[0].lines.every((l) => l.soundId)`, 60000, '4 個に声'); await idle(); await sleep(250); check('（用意）声が重なる', (await lap()) !== '', await lap());
    const before = await mark(); await push('後ろへずらす'); await sleep(250); const after = await shotsNow();
    check('後ろへずらした後も、話している人にカメラが合う', (await lap()) === '' && after[2].start > made[2].start + 0.5 && J(after.map((x) => x.cam).slice(1)) === J(made.map((x) => x.cam).slice(1)), J(after));
    check('手で置いたキーは動かない', await sx(`p.cuts[0].camera.some((k) => k.t === 1 && k.zoom === 1.1)`), J(await sx(`p.cuts[0].camera.map((k) => k.t)`)));
    await sx(`(st.setView({ frame: Math.round((p.cuts[0].lines[2].start + 0.3) * p.fps) }), 1)`); await sleep(500); await shot('AA-pushed');
    await ev(`document.querySelector('.sg-canvas').focus(); true`); await KEY.undo(); await sleep(150); check('元に戻す 1 回', (await mark()) === before);
  });

  await step('AB', '1 人で作った後に 2 人目を足す・作り直したカットの名前', async () => {
    await open(); await press('-', 'Minus', 189, { alt: true }); await waitFor(`document.getElementById('app').dataset.ws === 'scene' && !!window.__am.scene`, 15000, '11 が開く'); await sleep(300);
    await putScript(TALK[0]); await push('カットを作る'); await sleep(500); await putScript(TALK.join('\n')); await flip('今あるカットを全部消して作り直す'); await push('カットを作る'); await sleep(500);
    check('後から足した 2 人目は、色違い', (await looks()).every((x) => x === 'アキ=今の見た目・ハル=色違い'), J(await looks()));
    check('作り直したカットの名前は「カット 1」から', (await sx(`p.cuts.map((c) => c.name).join()`)) === 'カット 1,カット 2,カット 3', await sx(`p.cuts.map((c) => c.name).join()`)); await shot('AB-again');
    await flip('今あるカットを全部消して作り直す'); await push('カットを作る'); await sleep(500); check('後ろに足す時の番号は、続きから', (await sx(`p.cuts.map((c) => c.name).join()`)) === 'カット 1,カット 2,カット 3,カット 4,カット 5,カット 6', await sx(`p.cuts.map((c) => c.name).join()`));
  });

  await step('AC', '話す人をカットから消す → 知らせ・声・置き直し・人の居ないカットの行の見出し', async () => {
    await fromScript(); await engine(); await hit(`${card(1)}.querySelector('.se-when')`, 'セリフの時刻'); await sleep(200); const voiceBox = `[...document.querySelectorAll('#scene-panel select')].find((x) => x.checkVisibility() && [...x.options].some((o) => o.textContent.includes('高い声')))`;
    const setVoice = (id) => ev(`(() => { const s = ${voiceBox}; s.value = '${id}'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); const nameOfBox = () => ev(`(${voiceBox}).closest('.field, label')?.textContent ?? ''`);
    await setVoice(1); await sleep(200); const before = await mark(); const pickHaru = async () => { await sx(`(st.setView({ step: 3, pick: { kind: 'item', id: p.cuts[0].items.find((i) => i.name === 'ハル').id } }), 1)`); await sleep(250); };
    const gone = () => sx(`p.cuts[0].items.map((i) => i.name).join() + '/' + p.cuts[0].lines.filter((l) => l.away).length`); const quiet = () => ev(`document.getElementById('toast').textContent = ''; true`); const want = '「ハル」のセリフ 1 個は残ります。「ハル」を置くと、また話します';
    const ways = [['「カットから消す」', () => push('カットから消す')], ['一覧の「消す」', () => menu(`[...document.querySelectorAll('#scene-panel .se-item')].find((x) => x.textContent.includes('ハル')).querySelector('.ra-ibtn')`, '消す', 'ハルの操作')], ['Delete', async () => { await ev(`document.querySelector('.sg-canvas').focus(); true`); await press('Delete', 'Delete', 46); }]];
    for (const [i, [n, run]] of ways.entries()) {
      await pickHaru(); await quiet(); await run(); await sleep(250); const said = await note(); check(`${n}で消すと、セリフが残る事と、戻し方を知らせる`, said === want && (await gone()) === 'アキ/1', `${said}・${await gone()}`);
      if (i === 0) await shot('AC-removed');
      await ev(`document.querySelector('.sg-canvas').focus(); true`); await KEY.undo(); await sleep(200); check(`${n}: 元に戻す 1 回`, (await mark()) === before);
    }
    await pickHaru(); await push('カットから消す'); await sleep(200); await openStep(4); await hit(`${card(1)}.querySelector('.se-when')`, 'セリフの時刻'); await sleep(250); const box = await nameOfBox(); const shown = await ev(`(${voiceBox}).value`); await shot('AC-voice');
    check('外れたセリフの声の欄は、控えた人の声', box.includes('ハル の声') && shown === '1', `${box.slice(0, 20)}・${shown}`);
    // ナレーションの声で読ませたい時は、話す人でナレーションを選ぶ（本物のキーで。選べる物が 1 つも変わらないと、選んでも何も起きない）
    const whoBox = `${card(1)}.querySelector('select')`; const whoNow = () => ev(`${whoBox}.selectedOptions[0]?.textContent ?? ''`); const lost = await mark(); const gone1 = await whoNow(); await ev(`${whoBox}.focus(); true`); await press('Home', 'Home', 36); await sleep(250); const nar = await nameOfBox();
    check('外れたセリフの話す人は、控えた人の名前・ナレーションを選ぶと、ナレーションの声になる', gone1 === 'ハル（このカットに居ない）' && (await whoNow()) === 'ナレーション' && nar.includes('ナレーションの声') && (await gone()) === 'アキ/0', `${gone1} → ${await whoNow()}・${nar.slice(0, 20)}・${await gone()}`);
    await ev(`document.querySelector('.sg-canvas').focus(); true`); await KEY.undo(); await sleep(200); check('ナレーションを選んだ後も、元に戻す 1 回', (await mark()) === lost && (await whoNow()) === gone1, await whoNow());
    await push('声を作る', '#scene-panel .se-line.on button'); await voiced(1); const v = (await line(1)).sound.voice; check('外れたセリフの声は、控えた人の声で作る', v.speaker === 1, J(v));
    // 初めからナレーションのセリフは、ナレーションの声
    await push('＋ ナレーション'); await sleep(200); await send('Input.insertText', { text: 'はじめての動画' }); await sleep(200); await push('声を作る', '#scene-panel .se-line.on button'); await voiced(3); check('ナレーションのセリフは、ナレーションの声', (await line(3)).sound.voice.speaker === 0, J((await line(3)).sound.voice));
    await quiet(); await openStep(3); await sx(`(st.setView({ pick: { kind: 'item', id: p.cuts[0].items[0].id } }), 1)`); await sleep(200); await push('＋ ハル'); await sleep(250); check('置くと、また話す', await sx(`p.cuts[0].lines[1].actorId === p.cuts[0].items[1].id && !p.cuts[0].lines[1].away`));
    // 話すセリフの無い人なら、何も言わない
    await push('＋ ハル'); await sleep(200); await quiet(); await push('カットから消す'); await sleep(200); check('話すセリフの無い人を消した時は、何も言わない', (await note()) === '' && (await sx(`p.cuts[0].items.length`)) === 2, await note());
    // 人の居ないカット
    const labels = () => ev(`[...document.querySelectorAll('.st-row.st-item .st-lab')].map((x) => x.textContent).join()`); const was = await labels(); await openStep(2); await push('＋ カット'); await sleep(400); const now = await labels();
    check('人の居ないカットを開いても、行の見出しは空にならない', was === 'アキ,ハル' && now === 'アキ,ハル' && (await sx(`p.cuts.find((c) => c.id === st.view.cutId).items.length`)) === 0, `${was} → ${now}`); await shot('AC-empty');
  });

  await step('Z', 'コンソールのエラー 0', async () => {
    const errs = consoleErrors.filter((e) => !/Failed to load resource/.test(e));
    check(`エラー ${errs.length} 件`, errs.length === 0, errs.slice(0, 3).join(' / '));
  });

  console.log('\n==== 結果 ====');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.letter}] ${r.title}`);
  console.log(failed ? `FAIL（${failed} 件）` : 'ALL PASS');
}

try { await main(); } catch (e) { console.error('e2e-pro-scene-voice 失敗:', e.message); failed++; }
await cleanup();
process.exit(failed ? 1 : 0);
