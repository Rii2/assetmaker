// 「演じる」（③ の先頭の欄）の通し確認（Edge を CDP で動かす・Node 22 だけで動く）。仕様 docs/assetmaker/pro-ui-spec.md §5。
//
//   node scripts/e2e-pro-live.mjs --url http://127.0.0.1:5195/ --out-dir tests/out/e2e/pro-live [--steps A,B]
//
// 手順: A 手で動かす / B 録る・再生・録り直す / C 偽のマイク / D 自分の声を覚える / E 偽のカメラ / F 使えない時の文 / G 閉じ方ごとの片付け
//       H 今の動きに重ねる / I 配信用の窓 / J 撮った動画 / K キー（日本語入力・入力中・メニュー） / L 5 つの幅 × ライト／ダーク / M コンソールのエラー
// 本物のカメラ・マイク・AI サーバは使わない:
//   カメラとマイク = Edge の偽の機械（--use-fake-device-for-media-stream）。マイクの声は、tests/voice-synth.ts で作った母音の WAV（開くたびに読み直されるので、手順ごとに書き換える）。
//   顔を読む相手 = この中に立てる偽の AI サーバ（空いた番号・決まった顔を返す・終わりに閉じる）。
// 狙いの操作は、本物のマウスとキーの入力（CDP の Input.*）で行う。__am は、結果を読むのと用意にだけ使う。
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttp } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LANDING } from './nav.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5199/', out: join(process.cwd(), 'tests', 'out', 'e2e', 'pro-live'), steps: null };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const next = () => argv[++i];
  if (a === '--url') opt.url = next();
  else if (a === '--out-dir') opt.out = resolve(next()); // 偽の声の WAV の置き場にもなる。Edge の音の係は、相対の道を読めない
  else if (a === '--steps') opt.steps = next().split(',');
  else if (a === '--help') { console.log('使い方: ファイル先頭のコメントを見てください'); process.exit(0); }
  else throw new Error(`知らない引数: ${a}`);
}
if (!/[?&]e2e=1/.test(opt.url)) opt.url += (opt.url.includes('?') ? '&' : '?') + 'e2e=1';
mkdirSync(opt.out, { recursive: true });
/** 誰もいない AI サーバ（本番 5181 を叩かない）。 */
const DEAD_AI = 'http://127.0.0.1:5184';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });

// ---- 偽の声（母音の並びの WAV）-------------------------------------------------------------------
const WAV = join(opt.out, 'fake-mic.wav');
const FAST = ['a', 'i', 'u', 'e', 'o'].flatMap((v) => [[v, 0.5], ['pau', 0.14]]);
const SLOW = [...['a', 'i', 'u', 'e', 'o'].map((v) => [v, 2.5]), ['pau', 2.5]];
/**
 * list = [音素, 秒] の並び・who = 声の人（0 男・1 女・2 高い声）。Edge は、この WAV を繰り返し鳴らす。
 * 大きさを、人の声のように少し揺らす（1 秒に 5 回・±8%）。まったく揺れない音は、聞き取りの側が笛やうなりとみなして、声に数えない（voice/analyze.ts の gateOf）。
 * loud = 0 で、本当の無音（消音のマイク）。say は、いちばん大きい所を必ずそろえるので、'pau' だけを頼むと、床の雑音が大きな音になる。
 */
function voice(list, who = 1, loud = 1) {
  const code = `import { say, SPEAKERS } from ${JSON.stringify(pathToFileURL(join(ROOT, 'tests', 'voice-synth.ts')).href)}; import { writeFileSync } from 'node:fs';
const { pcm } = say(${JSON.stringify(list)}, SPEAKERS[${who}], { rate: 48000, lead: 0 }); const n = pcm.length * 2, b = Buffer.alloc(44 + n);
b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(48000, 24); b.writeUInt32LE(96000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n, 40);
for (let i = 0; i < pcm.length; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, pcm[i] * ${loud} * (1 + 0.08 * Math.sin((i / 48000) * 31.4)))) * 32767), 44 + i * 2);
writeFileSync(${JSON.stringify(WAV)}, b);`;
  const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', code], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`偽の声を作れません: ${r.stderr.slice(0, 400)}`);
}
voice(FAST);

// ---- 偽の AI サーバ（顔を読む口だけ）--------------------------------------------------------------
/** その人の右を向く・上を向く・右へかしげる（度）→ 顔の行列（tests/live.test.ts の matrixOf と同じ）。 */
function matrixOf(yaw, pitch, roll) {
  const r = (d) => [Math.cos((d * Math.PI) / 180), Math.sin((d * Math.PI) / 180)];
  const [cy, sy] = r(-yaw), [cx, sx] = r(-pitch), [cz, sz] = r(roll);
  return [cy * cz + sy * sx * sz, -cy * sz + sy * sx * cz, sy * cx, 0, cx * sz, cx * cz, -sx, 0, -sy * cz + cy * sx * sz, sy * sz + cy * sx * cz, cy * cx, -40, 0, 0, 0, 1];
}
const REST = { eyeBlinkLeft: 0.06, eyeBlinkRight: 0.06, jawOpen: 0.02, mouthPucker: 0.1, browInnerUp: 0.03 };
/** look = null（顔が写っていない）か、返す顔の向きを決める関数（n = 受け取った枚数）。 */
const face = { available: true, reason: '', down: false, look: () => ({}), frames: 0, jpeg: 0, stops: 0, status: 0, other: [], delay: 12, held: null }; // down = 途中で落ちたふり・delay = 1 枚を読むのにかかるミリ秒・held = 配列なら、返事をせずに溜める
/** 溜めた分も返事をして、いつもの速さに戻す。 */
const answer = () => { const l = face.held ?? []; Object.assign(face, { delay: 12, held: null }); for (const f of l) f(); };
/** 声のエンジンのふり（H3 だけで使う）。頼まれた声は、返さずに溜める。 */
const engine = { on: false, held: [] };
const front = () => { face.look = () => ({}); };
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Private-Network': 'true' };
const ai = createHttp((req, res) => {
  if (face.down) { req.socket.destroy(); return; }
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }
  const json = (o, status = 200) => { res.writeHead(status, { ...cors, 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  const parts = [];
  req.on('data', (d) => parts.push(d));
  req.on('end', () => {
    const path = req.url.split('?')[0];
    if (path === '/api/face/status') { face.status++; json({ available: face.available, running: false, reason: face.reason }); } else if (path === '/api/face/stop') { face.stops++; json({ ok: true }); } else if (path === '/api/face/frame') {
      const b = Buffer.concat(parts); if (b[0] === 0xff && b[1] === 0xd8) face.jpeg++;
      const l = face.look?.(face.frames++) ?? null;
      const reply = () => json({ face: l && { shapes: { ...REST, ...l.shapes }, matrix: matrixOf(l.yaw ?? 0, l.pitch ?? 0, l.roll ?? 0), box: [0.35, 0.3, 0.3, 0.4] } });
      if (face.held) face.held.push(reply); else setTimeout(reply, face.delay);
    } else if (engine.on && path === '/api/voice/speakers') json({ speakers: [{ name: 'ためしの声', styles: [{ id: 7, name: 'ノーマル' }] }] });
    else if (engine.on && path === '/api/voice') { const wav = readFileSync(WAV); engine.held.push(() => json({ duration: (wav.length - 44) / 96000, mouth: [], wav: wav.toString('base64') })); } else { face.other.push(path); json({ error: { code: 'not_found', message: 'この口はありません' } }, 404); }
  });
});
await new Promise((r) => ai.listen(0, '127.0.0.1', r));
const AI = `http://127.0.0.1:${ai.address().port}`;

// ---- ブラウザ -------------------------------------------------------------------------------
const port = await freePort();
const profile = mkdtempSync(join(tmpdir(), 'e2e-edge-'));
const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-component-update', '--disable-background-networking', '--no-default-browser-check', '--disable-extensions', '--mute-audio', '--disable-accelerated-2d-canvas',
  '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${WAV}`, '--window-size=1280,900', 'about:blank'], { stdio: 'ignore', windowsHide: true });
let ws = null;
const consoleErrors = [];
const results = [];
let failed = 0;
async function cleanup() {
  try { await Promise.race([send('Browser.close'), sleep(1500)]); } catch { /* もう閉じている */ }
  try { ws?.close(); } catch { /* ignore */ }
  if (edge.pid) spawnSync('taskkill', ['/PID', String(edge.pid), '/T', '/F'], { stdio: 'ignore' });
  ai.closeAllConnections(); ai.close();
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* ignore */ }
}
let id = 0;
const pending = new Map();
const waiters = [];
let chooserFile = null;
const send = (method, params = {}) => new Promise((res, rej) => { const n = ++id; pending.set(n, { res, rej }); ws.send(JSON.stringify({ id: n, method, params })); });
const once = (method) => new Promise((res) => waiters.push({ method, res }));
/** 許しを求めた回数・開いた機械・マイクをつないだ AudioContext・待ち時間を測る裏の係（blob: の Worker）・開いた窓・機械の一覧が届くまでの時間を控える。wait = 許しが返るまでを遅らせる（ミリ秒）・slow = 一覧を遅らせる・fail = わざと失敗させる名前・block = 窓を開かせない。 */
const SPY = `window.__e = { gum: [], tracks: [], mic: [], clocks: new Set(), opened: [], lists: [], wait: 0, slow: 0, fail: '', block: false };
{ const e = window.__e, md = navigator.mediaDevices, g = md && md.getUserMedia.bind(md);
  if (md) md.getUserMedia = async (c) => { e.gum.push(c.video ? 'camera' : 'mic'); if (e.fail) throw new DOMException('Requested device not found', e.fail); const s = await g(c); if (e.wait) await new Promise((r) => setTimeout(r, e.wait)); e.tracks.push(...s.getTracks()); return s; };
  const all = md && md.enumerateDevices.bind(md); if (md) md.enumerateDevices = async () => { const t = performance.now(); const l = await all(); e.lists.push(Math.round(performance.now() - t)); if (e.slow) await new Promise((r) => setTimeout(r, e.slow)); return l; };
  const P = AudioContext.prototype, m = P.createMediaStreamSource; P.createMediaStreamSource = function (...a) { e.mic.push(this); return m.apply(this, a); };
  const W = window.Worker; window.Worker = class extends W { constructor(u, x) { super(u, x); if (String(u).startsWith('blob:')) e.clocks.add(this); } terminate() { e.clocks.delete(this); super.terminate(); } };
  const o = window.open; window.open = (...a) => { const w = e.block ? null : o.apply(window, a); if (w) e.opened.push(w); return w; };
  e.alive = () => ({ tracks: e.tracks.filter((t) => t.readyState === 'live').length, audio: e.mic.filter((c) => c.state !== 'closed').length, clocks: e.clocks.size, windows: e.opened.filter((w) => !w.closed).length, got: e.tracks.length });
  let leaving = false; addEventListener('pagehide', () => { leaving = true; }); document.addEventListener('visibilitychange', () => { if (leaving) localStorage.setItem('e2e.alive', JSON.stringify(e.alive())); }); }`;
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
    if (m.method === 'Page.fileChooserOpened') { const files = chooserFile ? [chooserFile] : []; chooserFile = null; send('DOM.setFileInputFiles', { files, backendNodeId: m.params.backendNodeId }).catch(() => {}); return; }
    if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'assert')) consoleErrors.push('console: ' + m.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '));
    else if (m.method === 'Runtime.exceptionThrown') consoleErrors.push('exception: ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
    else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/beforeunload/.test(m.params.entry.text)) consoleErrors.push(`log: ${m.params.entry.text} ${m.params.entry.url ?? ''}`);
    for (const w of [...waiters]) if (w.method === m.method) { waiters.splice(waiters.indexOf(w), 1); w.res(m.params); }
  };
  for (const d of ['Page', 'Runtime', 'Log', 'DOM', 'Network']) await send(`${d}.enable`);
  await send('Page.setInterceptFileChooserDialog', { enabled: true });
  await send('Browser.setDownloadBehavior', { behavior: 'deny' }); // 利用者のダウンロードの置き場に、物を出さない
  await send('Network.setBlockedURLs', { urls: ['http://127.0.0.1:5181/*', 'http://localhost:5181/*'] }); // 本番の AI サーバへは、何があっても送らない（送ろうとしたら、エラーになって M で分かる）
  for (const source of [LANDING, `try { localStorage.getItem('assetmaker.aiUrl') ?? localStorage.setItem('assetmaker.aiUrl', ${JSON.stringify(AI)}); } catch {}`, SPY]) await send('Page.addScriptToEvaluateOnNewDocument', { source });
}
async function setSize(w, h, dark = false) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
}
async function open() {
  await setSize(1280, 900);
  const l = once('Page.loadEventFired');
  await send('Page.navigate', { url: opt.url });
  await Promise.race([l, sleep(20000)]);
  await ev(`localStorage.clear(); localStorage.setItem('assetmaker.aiUrl', '${AI}'); ['work', 'rig', 'scene', 'rig.guide'].forEach((n) => indexedDB.deleteDatabase('assetmaker.' + n)); 0`);
  const l2 = once('Page.loadEventFired');
  await send('Page.reload');
  await Promise.race([l2, sleep(20000)]);
  await sleep(600);
}
async function ev(expr, userGesture = false) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture });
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
const origin = new URL(opt.url).origin;
/** カメラとマイクの許し（granted・denied）。何も決めていない時は、画面の無い Edge では断られる。 */
const allow = (setting, names = ['camera', 'microphone']) => Promise.all(names.map((name) => send('Browser.setPermission', { permission: { name }, setting, origin })));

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
  const before = failed; const t0 = Date.now();
  try { await reset(); await fn(); } catch (e) { check('手順が最後まで進む', false, e.message); try { await shot(`${letter}-error`); } catch { /* ignore */ } }
  results.push({ letter, title, ok: failed === before, sec: Math.round((Date.now() - t0) / 1000) });
}

// ---- この通しの道具 --------------------------------------------------------------------------
const D = 'window.__am.rig.debug';
const CV = `document.querySelector('#rig-stage .rg-canvas')`;
/** 「=文」は、その文の見えているボタン。ほかは CSS。 */
const Q = (s) => (s[0] === '=' ? `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(s.slice(1))} && b.getClientRects().length > 0)` : `document.querySelector(${JSON.stringify(s)})`);
const setView = (p) => ev(`${D}.store.setView(${JSON.stringify(p)}); true`);
const view = () => ev(`JSON.parse(JSON.stringify(${D}.store.view))`);
const data = (k) => ev(`${CV}.dataset.${k}`);
const frames = (n = 3) => ev(`new Promise((r) => { let k = ${n}; const f = () => (k-- > 0 ? requestAnimationFrame(f) : r(true)); f(); })`);
/** 欄の段階（idle・wait・count・rec・making）。閉じていれば closed。 */
const phase = () => ev(`document.querySelector('.lv-panel')?.dataset.state ?? 'closed'`);
const inPhase = (p, ms = 15000) => waitFor(`(document.querySelector('.lv-panel')?.dataset.state ?? 'closed') === '${p}'`, ms, `段階 ${p}`);
/** 見えている文（無ければ空）。 */
const text = (s) => ev(`(() => { const e = ${Q(s)}; return e && e.getClientRects().length ? e.textContent.trim() : ''; })()`);
/** 欄の中に出ている、失敗と知らせの文。 */
const notes = () => ev(`[...document.querySelectorAll('.lv .lv-note')].filter((e) => e.getClientRects().length).map((e) => (e.classList.contains('lv-bad') ? '!' : '') + e.textContent)`);
const motions = () => ev(`${D}.store.motions.map((m) => ({ id: m.id, name: m.name, duration: m.duration, loop: m.loop }))`);
const motion = (id2) => ev(`JSON.parse(JSON.stringify(${D}.store.motions.find((m) => m.id === ${JSON.stringify(id2)}) ?? null))`);
const guide = (id2) => ev(`(() => { const g = ${D}.guide.get(${JSON.stringify(id2)}); if (!g) return null; let top = 0; for (const v of g.pcm.channels[0]) top = Math.max(top, Math.abs(v)); return { name: g.name, seconds: g.pcm.length / 48000, top: +top.toFixed(3), offset: g.offset }; })()`);
const alive = () => ev(`window.__e.alive()`);
/** 使っている機械が抜けたふり（ブラウザが track に出す知らせ）。 */
const unplug = (kind) => ev(`(() => { const t = window.__e.tracks.find((x) => x.kind === '${kind}' && x.readyState === 'live'); t.dispatchEvent(new Event('ended')); return true; })()`);
/** ステージの絵を控える・2 つの違い（はっきり違う画素の数）。 */
const grab = (name) => ev(`(() => { const c = ${CV}; (window.__img ??= {})['${name}'] = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; return true; })()`);
const diff = (a, b) => ev(`(() => { const x = window.__img['${a}'], y = window.__img['${b}']; if (x.length !== y.length) return -1; let n = 0; for (let i = 0; i < x.length; i += 4) if (Math.max(Math.abs(x[i] - y[i]), Math.abs(x[i + 1] - y[i + 1]), Math.abs(x[i + 2] - y[i + 2]), Math.abs(x[i + 3] - y[i + 3])) > 24) n++; return n; })()`);
const mouse = (type, x, y, o = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !o.buttons ? 'none' : 'left', buttons: type === 'mouseReleased' ? 0 : type === 'mousePressed' ? 1 : 0, clickCount: 1, ...o });
async function clickAt(x, y) { await mouse('mouseMoved', x, y); await mouse('mousePressed', x, y); await mouse('mouseReleased', x, y); await frames(3); }
/** 押す所を見える所へ送ってから（下に残る「録る」の帯の下なら、真ん中まで）、真ん中を押す。ほかの物が上に載っていて押せない時は失敗。 */
async function press(s) {
  await frames(2); // 直前の操作で変わった並びは、次のコマで描き直される（スタジオを開くと、③ のボタンは 47px 下がる）
  const c = await ev(`(() => { const e = ${Q(s)}; if (!e) return null; let c; for (const block of ['nearest', 'center']) { e.scrollIntoView({ block }); const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, hit = document.elementFromPoint(x, y); c = { x, y, ok: !!hit && (e.contains(hit) || (hit.contains(e) && !!hit.closest('label'))), on: hit?.className ?? '', off: e.disabled === true || !!e.closest('fieldset:disabled') }; if (c.ok) break; } return c; })()`);
  if (!c) throw new Error(`押す物がありません: ${s}`);
  if (c.off) throw new Error(`押せない状態です: ${s}`);
  if (!c.ok) throw new Error(`上に「${c.on}」が載っていて押せません: ${s}`);
  await clickAt(c.x, c.y);
}
/** 盤の上へマウスを動かす（-1〜1）。 */
const PAD = '.lv-pad';
async function aim(x, y, type = 'mouseMoved', o = {}) {
  const r = await ev(`(() => { const e = ${Q(PAD)}; e.scrollIntoView({ block: 'nearest' }); const b = e.getBoundingClientRect(); return { l: b.left, t: b.top, w: b.width, h: b.height }; })()`);
  await mouse(type, r.l + (r.w * (x * 0.94 + 1)) / 2, r.t + (r.h * (y * 0.94 + 1)) / 2, o);
}
const away = () => mouse('mouseMoved', 4, 4);
const KEYS = { ' ': ['Space', 32], Escape: ['Escape', 27], ArrowLeft: ['ArrowLeft', 37], ArrowRight: ['ArrowRight', 39], ArrowUp: ['ArrowUp', 38], ArrowDown: ['ArrowDown', 40], Tab: ['Tab', 9], Enter: ['Enter', 13] };
const keyOf = (k) => KEYS[k] ?? [`Key${k.toUpperCase()}`, k.toUpperCase().charCodeAt(0)];
/** キーを押す・離す。ime = 日本語入力が受け取った打鍵（key が Process・番号 229）。 */
const down = (k, o = {}) => { const [code, vk] = keyOf(k); return send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: o.ime ? 'Process' : k, code, windowsVirtualKeyCode: o.ime ? 229 : vk, modifiers: o.mod ?? 0, autoRepeat: !!o.repeat }); };
const up = (k, o = {}) => { const [code, vk] = keyOf(k); return send('Input.dispatchKeyEvent', { type: 'keyUp', key: o.ime ? 'Process' : k, code, windowsVirtualKeyCode: o.ime ? 229 : vk, modifiers: o.mod ?? 0 }); };
async function key(k, o = {}) { await down(k, o); await up(k, o); await frames(3); }
const pressed = (hold) => ev(`document.querySelector('.lv [data-hold="${hold}"]').getAttribute('aria-pressed') === 'true'`);
const altKey = (code) => ev(`document.body.dispatchEvent(new KeyboardEvent('keydown', { code: '${code}', key: '${code.replace('Digit', '')}', altKey: true, bubbles: true })); true`);
/** 欄を開く（③ の「演じて作る…」を本当に押す）。 */
async function openPanel() { await press('=演じて作る…'); await waitFor(`!!document.querySelector('.lv-panel')`, 5000, '「演じる」の欄が開く'); await frames(4); }
const useOn = (u) => ev(`(() => { const b = document.querySelector('.lv [data-use="${u}"]'); return b.getAttribute('aria-pressed') === 'true' && b.getAttribute('aria-busy') === 'false'; })()`);
async function use(u, ms = 15000) { await press(`.lv [data-use="${u}"]`); await waitFor(`document.querySelector('.lv [data-use="${u}"]').getAttribute('aria-busy') === 'false'`, ms, `${u} の用意`); await frames(3); }
/** 数えてから録り始めるまで待つ。 */
async function startRec() { await key('r'); await inPhase('rec', 8000); }
const noteText = () => text('.lv-made .rm-note');
const made = (ms = 20000) => waitFor(`!!document.querySelector('.lv-made')`, ms, '録り終えた知らせ');
/** 録画した webm の音の塊の時刻だけを、ms 遅らせた写し（撮り始めの後から音が始まる動画）。 */
function lateSound(src, ms) {
  const b = Buffer.from(src), IN = new Set([0x18538067, 0x1549a966, 0x1654ae6b, 0xae, 0x1f43b675, 0xa0]), wide = (p) => Math.clz32(b[p]) - 23; let num = 0, sound = 0, n = 0;
  for (let p = 0; p < b.length;) {
    const i = wide(p), id = b.readUIntBE(p, i), q = p + i, w = wide(q); let size = b[q] - 2 ** (8 - w); for (let k = 1; k < w; k++) size = size * 256 + b[q + k];
    p = q + w; if (IN.has(id)) continue;
    if (id === 0xd7) num = b[p]; else if (id === 0x83 && b[p] === 2) sound = num; else if ((id === 0xa3 || id === 0xa1) && b[p] === (0x80 | sound)) { b.writeInt16BE(b.readInt16BE(p + 1) + ms, p + 1); n++; }
    p += size;
  }
  if (!n) throw new Error('音の塊が見つからない');
  return b;
}
/** 動きの口の形（開いている間だけ・続いた同じ形は 1 つに）。 */
const shapesOf = (m) => (m.slotTracks?.find((s) => s.slot === 'mouth')?.tags ?? []).filter((k) => k.tag === 'open' && k.shape && k.shape !== 'n').map((k) => k.shape).filter((s, i, l) => i === 0 || s !== l[i - 1]);
const trackOf = (m, bone, prop) => m.tracks.find((x) => x.bone === bone && x.prop === prop)?.keys ?? [];

/** どの手順も、③・サンプルのキャラクター・動き無し・自動の動きなし・許しあり・カメラの前に正面の顔、から始める。 */
async function reset() {
  await setSize(1280, 900);
  await ev(`(() => { document.querySelector('.lv-head .btn')?.click(); document.querySelector('.lv-x')?.click(); for (const w of window.__e.opened) w.close(); Object.assign(window.__e, { gum: [], tracks: [], mic: [], opened: [], lists: [], wait: 0, slow: 0, fail: '', block: false }); localStorage.removeItem('assetmaker.live.prefs'); localStorage.removeItem('assetmaker.live.calib'); localStorage.setItem('assetmaker.aiUrl', '${AI}'); return true; })()`);
  if (!(await ev(`!!${D}.store.character`))) { await ev(`${D}.actions.loadSample().then(() => true)`); await waitFor(`!!${D}.store.character`, 20000, 'サンプルが入る'); }
  await ev(`(() => { const s = ${D}.store; for (const m of [...s.motions]) s.removeMotion(m.id, ''); return true; })()`);
  await setView({ step: 3, animId: null, studio: false, playing: false, speed: 1, auto: { breath: 0, blink: 0, sway: 0 }, showBones: false, selectedSlot: null, selectedBone: null, bg: 'light', range: null, finish: false, trail: false, onion: false });
  answer(); Object.assign(face, { available: true, reason: '', down: false, frames: 0, jpeg: 0, stops: 0, status: 0 }); front();
  await allow('granted');
  await away();
  await ev(`document.activeElement?.blur?.(); true`);
  await frames(3);
}

async function main() {
  await connect();
  await open();
  await altKey('Digit0');
  await waitFor(`document.getElementById('app').dataset.ws === 'rig' && !!window.__am?.rig?.debug`, 15000, '10 の読み込み');
  await ev(`${D}.actions.loadSample().then(() => true)`);
  await waitFor(`!!${D}.store.character`, 20000, 'サンプルが入る');
  await sleep(400);

  await step('A', '開く・手で動かすと、絵が変わる', async () => {
    await openPanel();
    check('欄が開き、③ のほかの欄は「ほかの設定」1 つに畳まれる（顔の動きは残る）', (await ev(`(() => { const o = document.querySelector('.rm-others'); return !!o && !o.open && o.querySelector('.rm-others-body').childElementCount >= 4 && ![...o.querySelector('.rm-others-body').children].some((x) => x.checkVisibility()); })()`)) && (await text('.lv-title')) === '演じる');
    check('初めは「手で」だけ・カメラもマイクも求めない', (await useOn('hand')) && !(await useOn('camera')) && !(await useOn('mic')) && (await ev(`window.__e.gum.length`)) === 0);
    check('ステージは演じている・盤にフォーカス', (await data('live')) === '1' && (await ev(`document.activeElement === ${Q(PAD)}`)));
    await sleep(300);
    await grab('rest');
    await shot('A-open');
    await aim(1, 0); await sleep(700); await grab('right');
    await aim(-1, 0); await sleep(700); await grab('left');
    await aim(0, -1); await sleep(700); await grab('up');
    const d = [await diff('rest', 'right'), await diff('rest', 'left'), await diff('left', 'right'), await diff('rest', 'up')];
    check('盤の上を動かすと、その方を向く（右・左・上で、別の絵）', d.every((n) => n > 60), `違う画素 ${d.join('・')}`);
    await aim(0, 0); await sleep(700); await grab('front');
    await aim(0, 0, 'mousePressed'); await sleep(500); await grab('shut');
    const eyes = await diff('front', 'shut');
    check('押している間だけ、目を閉じる', eyes > 20 && (await pressed('blink')), `違う画素 ${eyes}`);
    await aim(0, 0, 'mouseReleased'); await sleep(600); await grab('open');
    check('離すと、開く', (await diff('front', 'open')) < eyes / 5 && !(await pressed('blink')), `違う画素 ${await diff('front', 'open')}`);
    const seen = [];
    for (const k of ['a', 'i', 'u', 'e', 'o']) {
      await down(k); await sleep(350); await grab(`m-${k}`);
      seen.push([await diff('open', `m-${k}`), await pressed(k), await text('.lv-mouth')].join(' '));
      if (k === 'a') await shot('A-mouth');
      await up(k); await sleep(250);
    }
    check('A I U E O を押している間、口が動く・どれが動かしているかが字で出る', seen.every((s, i) => +s.split(' ')[0] > 15 && s.includes('true') && s.includes(`キーで動いています「${'あいうえお'[i]}」`)), seen.join(' / '));
    const tilt = [];
    for (const k of ['q', 'w']) { await down(k); await sleep(700); await grab(`t-${k}`); tilt.push(await diff('open', `t-${k}`)); await up(k); await sleep(500); }
    check('Q と W で、左右にかしげる', tilt.every((n) => n > 100) && (await diff('t-q', 't-w')) > 100, `違う画素 ${tilt.join('・')}`);
    await away(); await sleep(900); await grab('back');
    check('盤を離れると、正面へ戻る', (await diff('rest', 'back')) < d[0] / 10, `違う画素 ${await diff('rest', 'back')}`);
    await down('ArrowRight'); await sleep(700); await grab('key-right'); await up('ArrowRight');
    check('盤にフォーカスがあれば、矢印でも向く', (await diff('rest', 'key-right')) > 60 && (await diff('right', 'key-right')) < d[0] / 2, `違う画素 ${await diff('rest', 'key-right')}`);
    await sleep(900);
    const box = await ev(`(() => { const b = ${Q('.lv [data-hold="q"]')}.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
    await mouse('mouseMoved', box.x, box.y); await mouse('mousePressed', box.x, box.y); await sleep(600); await grab('btn'); const held = await pressed('q');
    await mouse('mouseReleased', box.x, box.y); await sleep(200);
    check('画面のボタンでも、押している間だけ効く', held && (await diff('rest', 'btn')) > 100 && !(await pressed('q')));
    await press('=閉じる');
    check('閉じると、ステージは元に戻り、開いたボタンにフォーカスが戻る', (await phase()) === 'closed' && (await data('live')) === '0' && (await ev(`document.activeElement?.textContent`)) === '演じて作る…' && (await motions()).length === 0);
  });

  await step('B', '録る → 動きが増える → 再生で同じ動き', async () => {
    await openPanel();
    await sleep(300); await grab('rest');
    await key('r');
    const counted = [];
    for (let i = 0; i < 60 && (await phase()) !== 'rec'; i++) { const n = await text('.lv-cover b'); if (n && counted.at(-1) !== n) { counted.push(n); if (n === '2') await shot('B-count'); } await sleep(50); }
    check('R を押すと、3・2・1 と数えてから録り始める（ステージの中央に大きく出る）', counted.join('') === '321', counted.join('・'));
    await aim(0.9, 0.4); await down('a'); await sleep(800);
    const t1 = parseFloat(await text('.lv-time')); await grab('r1'); await shot('B-rec');
    const frame = await ev(`(() => { const c = document.querySelector('.lv-cover'), s = getComputedStyle(c), v = document.querySelector('#rig-stage .rg-view').getBoundingClientRect(), r = c.getBoundingClientRect(); return { w: parseFloat(s.borderTopWidth), fits: Math.abs(r.width - v.width) < 1 && Math.abs(r.height - v.height) < 1, time: c.querySelector('span').textContent }; })()`);
    check('録っている間は、ステージの縁に赤い枠と時間', frame.w >= 2 && frame.fits && /^\d+\.\d 秒$/.test(frame.time), JSON.stringify(frame));
    check('録っている間は、設定を変えられない・ボタンは「止める」', (await ev(`[...document.querySelectorAll('.lv .lv-lock')].every((f) => f.disabled)`)) && (await text('.lv-rec')).startsWith('止める'));
    await sleep(300); await up('a'); await aim(-0.9, -0.3); await down('i'); await down('w'); await sleep(900);
    const t2 = parseFloat(await text('.lv-time')); await grab('r2'); await sleep(300); await up('i'); await up('w');
    await press('.lv-rec');
    await made();
    const list = await motions(); const m = await motion(list[0]?.id);
    check('止めると、自分の動きが 1 つ増えて、選ばれて、再生されている', list.length === 1 && list[0].name === '演じた動き 1' && (await view()).animId === list[0].id && (await view()).playing && (await phase()) === 'closed', JSON.stringify(list));
    check('知らせに、名前と長さ', new RegExp(`^「演じた動き 1」を作りました（${list[0].duration.toFixed(1)} 秒）$`).test(await noteText()), await noteText());
    await shot('B-made');
    await sleep(200);
    await ev(`${D}.stage.seek(${t1 + 0.05}); true`); await frames(4); await grab('p1');
    await ev(`${D}.stage.seek(${t2 + 0.05}); true`); await frames(4); await grab('p2');
    const d = { r1: await diff('rest', 'r1'), p1: await diff('r1', 'p1'), r2: await diff('rest', 'r2'), p2: await diff('r2', 'p2'), other: await diff('p1', 'p2') };
    check('再生すると、演じた時と同じ絵になる（2 つの時刻で。違いは、動いた分の 1 割より小さい）', d.r1 > 100 && d.r2 > 100 && d.other > 100 && d.p1 < d.r1 / 10 && d.p2 < d.r2 / 10, `${t1} 秒と ${t2} 秒・${JSON.stringify(d)}`);
    check('口も録れている（あ → い）', shapesOf(m).join('') === 'ai', shapesOf(m).join('・'));

    await press('=もう一度録る');
    await inPhase('count', 5000);
    check('「もう一度録る」で、欄が開いて、そのまま数え始める（前の物は残る）', (await motions()).length === 1);
    await inPhase('rec', 8000); await aim(0.5, 0); await sleep(400);
    await key('Escape');
    check('Esc で、録るのをやめる（録った物は捨てる・欄は開いたまま）', (await phase()) === 'idle' && (await motions()).length === 1 && (await notes()).join().includes('やめました'), (await notes()).join(' / '));
    await key('Escape');
    check('もう一度 Esc で、閉じる（フォーカスは、初めに開いたボタンへ戻る）', (await phase()) === 'closed' && (await data('live')) === '0' && (await ev(`document.activeElement?.textContent`)) === '演じて作る…', await ev(`document.activeElement?.tagName`));

    // 3 つ数えない・動かない・20 秒
    await openPanel();
    await press('.lv-dock .chk'); await away(); await sleep(800);
    await key('r');
    check('「3 つ数えてから」を外すと、すぐ録り始める', (await phase()) === 'rec');
    await sleep(700); await key('r');
    await inPhase('idle');
    check('何も動かなければ「動きが録れませんでした」と、次の手', (await notes()).some((s) => s.startsWith('!動きが録れませんでした。') && s.includes('盤の上')) && (await motions()).length === 1, (await notes()).join(' / '));
    await shot('B-nothing');
    await key('r'); const t0 = Date.now();
    for (let i = 0; i < 10; i++) { await aim(i % 2 ? 0.8 : -0.8, 0); await sleep(250); }
    await made(30000);
    const long = (await motions()).at(-1);
    check('20 秒で、自分から終わる', long.duration === 20 && (await motions()).length === 2 && long.name === '演じた動き 2', `${long.name}・${long.duration} 秒・待った ${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
    await key('z', { mod: 2 });
    check('元に戻す 1 回で、動きが消える（知らせも消える）', (await motions()).length === 1 && (await noteText()) === '');
    check('設定は、次に開いた時も残る（数えない）', JSON.parse(await ev(`localStorage.getItem('assetmaker.live.prefs')`)).count === false);
    // 「もう一度録る」を押すと、マウスの下に「使う物」の「?」が来る
    await openPanel(); await key('r'); await aim(0.7, 0); await sleep(700); await key('r'); await made(); await press('=もう一度録る'); await inPhase('rec', 8000);
    const q = await ev(`(() => { const r = document.querySelector('.lv .help').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`); await mouse('mouseMoved', q.x, q.y); await sleep(400);
    const pop = await ev(`(() => { const w = document.querySelector('.lv .help-wrap'); return { on: w.classList.contains('open'), shown: w.querySelector('.help-pop').getClientRects().length }; })()`); await shot('B-again');
    await key('Escape'); const one = await phase(); await key('Escape'); const two = await phase();
    check('録っている間は、「?」の上にマウスが在っても、吹き出しが盤にかぶらない・Esc 1 回でやめて、もう 1 回で閉じる', pop.on && pop.shown === 0 && one === 'idle' && two === 'closed', `${JSON.stringify(pop)}・${one} → ${two}`);
  });

  await step('C', '偽のマイク: 計器・口の字・録った動きの口と音', async () => {
    voice(FAST);
    const PICK = `document.querySelector('.lv [role="group"][aria-label="マイク"] .lv-pick select')`; const names = () => ev(`[...${PICK}.options].map((o) => o.textContent)`);
    await openPanel(); await ev(`window.__e.slow = 1500; true`);
    await use('mic'); const early = await names(); await ev(`window.__e.slow = 0; true`);
    check('押した時に、マイクだけを 1 回求める', (await ev(`window.__e.gum.join()`)) === 'mic' && (await alive()).tracks === 1);
    const heard = await ev(`new Promise((res) => { const kana = new Set(), level = []; const t0 = performance.now(); const f = () => { const k = document.querySelector('.lv-kana').textContent; if (k) kana.add(k); level.push(+document.querySelector('.lv .lv-meter[role="meter"]').getAttribute('aria-valuenow')); if (performance.now() - t0 < 4500) requestAnimationFrame(f); else res({ kana: [...kana].join(''), lo: Math.min(...level), hi: Math.max(...level) }); }; requestAnimationFrame(f); })`);
    check('計器が上下して、口の字が変わる', heard.hi > 50 && heard.hi - heard.lo > 25 && heard.kana.replace(/[「」]/g, '').length >= 4, JSON.stringify(heard));
    const said = [await text('.lv-mouth'), await ev(`document.querySelector('.lv').innerText.replace(/\\s/g, '').includes('音は、「録る」を押した時だけ、手元に残ります')`)];
    check('どれが口を動かしているか・音の断り', said[0].startsWith('口は、マイクで動いています') && said[1], JSON.stringify(said));
    await waitFor(`[...${PICK}.options].some((o) => o.textContent.includes('Fake'))`, 20000, '機械の一覧'); const listed = await names();
    check('機械の名前が並ぶ。一覧が届くまでも、空の箱にしない', early.join() === '調べています…' && listed.length >= 2 && listed.every((s) => s.includes('Fake')) && (await ev(`${PICK}.value === window.__e.tracks.at(-1).getSettings().deviceId`)), `${early.join()} → ${listed.join('・')}（ブラウザが一覧を返すまで ${(await ev(`window.__e.lists.join('・')`))} ミリ秒）`);
    await shot('C-mic');
    await startRec();
    for (let i = 0; i < 8; i++) { await aim(i % 2 ? 0.7 : -0.7, 0); await sleep(500); }
    await key('r');
    await made();
    const m = await motion((await motions())[0].id); const g = await guide(m.id); const shapes = shapesOf(m);
    check('録った動きの口に、2 種類以上の形が入る', new Set(shapes).size >= 2, shapes.join('・'));
    const ring = 'aiueo'; const order = shapes.slice(1).filter((s, i) => ring[(ring.indexOf(shapes[i]) + 1) % 5] === s).length;
    check('口の並びは、鳴らした母音の並び（あ→い→う→え→お）のとおり', shapes.length >= 4 && order >= (shapes.length - 1) * 0.75, `${order}/${shapes.length - 1}`);
    check('音が敷かれる（録った声・頭から・動きの長さまで。終わりの、まだ届いていない切れは 0.1 秒まで）', g && g.name === '録った声' && g.seconds <= m.duration + 1e-3 && m.duration - g.seconds < 0.1 && g.offset === 0 && g.top > 0.05, `動き ${m.duration.toFixed(3)} 秒・${JSON.stringify(g)}`);
    check('顔の向きも、同じ動きに入っている・知らせに「音つき」', trackOf(m, 'faceTurn', 'tx').length > 2 && (await noteText()).includes('音つき'), await noteText());
    await waitFor(`${CV}.dataset.audio === '1'`, 5000, '再生で音が鳴る');
    const a = await alive();
    check('閉じた後に、マイクも音の部品も生きていない', a.tracks === 0 && a.audio === 0 && a.got === 1, JSON.stringify(a));
    await setView({ playing: false });

    // 声を録っている間に、キーの口より声が勝つ・口を切れば音だけ
    await openPanel(); await use('mic');
    await press('=動かす所と強さ') .catch(async () => { await press('.lv-fold summary'); });
    await press('.lv-part[data-part="mouth"] .chk'); await sleep(200);
    check('口を切ると、その事が字で出る', (await text('.lv-mouth')).includes('切ってあります'), await text('.lv-mouth'));
    await press('.lv-dock .chk'); await key('r'); await aim(0.8, 0); await sleep(1200); await key('r'); await made();
    const m2 = await motion((await motions()).at(-1).id);
    check('口を切って録ると、口のキーは入らず、音だけが敷かれる', shapesOf(m2).length === 0 && (await guide(m2.id)) !== null, `${shapesOf(m2).length}`);
    await setView({ playing: false });

    // 機械を替える・途中で外れる・消音（口は、また入れて、強さを 40% に）
    await openPanel(); await use('mic'); await press('.lv-fold summary'); await press('.lv-part[data-part="mouth"] .chk'); await ev(`(() => { const r = document.querySelector('.lv-part[data-part="mouth"] input[type="range"]'); r.value = '0.4'; r.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    const device = () => ev(`(() => { const t = window.__e.tracks.filter((x) => x.readyState === 'live'); return { n: t.length, id: t.at(-1)?.getSettings().deviceId ?? '', kept: JSON.parse(localStorage.getItem('assetmaker.live.prefs')).mic, shown: ${PICK}.value }; })()`);
    await waitFor(`${PICK}.options.length > 1`, 20000, '機械の一覧'); const one = await device(); await ev(`window.__e.wait = 900; ${PICK}.focus(); true`); await key('ArrowDown'); await sleep(150);
    const held = [await ev(`document.querySelector('.lv-rec').disabled`), (await notes()).join(' / '), await useOn('mic')]; await key('r');
    check('つなぎ替えている途中は、録れない（わけが出る。黙って音の無い録りにしない）', held[0] && held[1].includes('用意ができると、録れます') && !held[2] && (await phase()) === 'idle', held.join('・')); await ev(`window.__e.wait = 0; true`);
    await waitFor(`window.__e.tracks.at(-1).readyState === 'live' && window.__e.tracks.at(-1).getSettings().deviceId !== '${one.id}'`, 8000, '別のマイク'); await sleep(400);
    const two = await device();
    check('マイクを替えると、前の物を放して、つなぎ直す・覚える', one.n === 1 && two.n === 1 && two.id !== one.id && two.kept === two.id && two.shown === two.id && (await useOn('mic')) && (await alive()).audio === 1, `生きている機械 ${one.n} → ${two.n}`);
    const at = await ev(`document.activeElement.tagName`); await key('r'); await sleep(100);
    check('機械を選んだすぐ後（選ぶ箱にフォーカスが残っている）でも、R で録れる', at === 'SELECT' && (await phase()) === 'rec' && (await device()).id === two.id, `${at}・${await phase()}`);
    await aim(0.8, 0); await sleep(700); await unplug('audio'); await sleep(300);
    check('録っている途中でマイクが抜けたら、理由を出してマイクだけを切る（録りは続く）', (await phase()) === 'rec' && !(await useOn('mic')) && (await useOn('hand')) && (await notes()).some((s) => s.startsWith('!') && s.includes('マイク')) && (await alive()).tracks === 0 && (await alive()).audio === 0, (await notes()).join(' / '));
    await sleep(500); await key('r'); await made();
    // 数えている間に、マイクだけが抜けた: 録り始めない
    const m3 = await motion((await motions()).at(-1).id);
    const wide = (m3.slotTracks?.find((s) => s.slot === 'mouth')?.tags ?? []).filter((k) => k.tag === 'open').map((k) => k.level);
    check('「口」の強さ 40% は、録った後の口（声から作る）にも効く', wide.length > 0 && Math.max(...wide) <= 0.4, `開き ${wide.join('・')}`);
    // 数えている間に、1 つだけ使っていたマイクが抜けたら、録り始めない
    await openPanel(); if (await useOn('hand')) await press('.lv-use[data-use="hand"]'); if (!(await useOn('mic'))) await use('mic'); const had = await ev(`document.querySelector('.lv-dock .chk input').checked`); if (!had) await press('.lv-dock .chk');
    await key('r'); await sleep(300); const c0 = await phase(); await unplug('audio'); await sleep(300); const c1 = await phase(); await sleep(3200);
    check('数えている間にマイクだけが抜けたら、録り始めずに、わけを出す', c0 === 'count' && c1 === 'idle' && (await phase()) === 'idle' && (await notes()).some((x) => x.startsWith('!') && x.includes('マイク')), `${c0} → ${c1}・${(await notes()).join(' / ')}`);
    if (!had) await press('.lv-dock .chk'); await key('Escape');
    check('抜けるまでの声は、録れている', (await guide(m3.id))?.seconds > 0.4 && (await guide(m3.id)).seconds < m3.duration, `${JSON.stringify(await guide(m3.id))}・動き ${m3.duration.toFixed(2)} 秒`);
    await setView({ playing: false });
    voice([['pau', 3]], 1, 0); await openPanel(); await use('mic'); await waitFor(`[...document.querySelectorAll('.lv .lv-bad')].some((e) => e.textContent.includes('音が入っていません'))`, 8000, '消音の知らせ');
    check('音が入ってこなければ、3 秒で知らせる（次の手つき・録るのは止めない）', (await notes()).some((s) => s.includes('消音（ミュート）を切るか')) && (await ev(`!document.querySelector('.lv-rec').disabled`)), (await notes()).join(' / '));
    voice(FAST); await press('=閉じる');
  });

  await step('D', '自分の声を覚える', async () => {
    voice(SLOW, 2);
    await openPanel(); await use('mic');
    // 声が 2.5 秒ずつ「あいうえお」と鳴って 2.5 秒静まる。静まった所（計器が 0）を待ち、「あ」が鳴り始める 0.6 秒ほど前に押す
    // （見せる側は、1 秒の間と 1.5 秒の録り。その字の声の真ん中あたりに録りが収まる）
    const QUIET = `document.querySelector('.lv .lv-meter[role="meter"]').getAttribute('aria-valuenow') === '0'`;
    await waitFor(`!(${QUIET})`, 20000, '声が聞こえる'); await waitFor(QUIET, 20000, '静かになる');
    await sleep(1000);
    await press('=自分の声を覚える…');
    const seen = []; const heard = []; // heard = 録っている間に聞こえた字（鳴らしている声と、見せている字がそろっているか）
    for (let i = 0; i < 500 && (await ev(`!document.querySelector('.lv-learn').hidden`)); i++) {
      const [s, now, k] = await ev(`[document.querySelector('.lv-letter').textContent, document.querySelector('.lv-learn').classList.contains('lv-now'), document.querySelector('.lv-kana').textContent]`);
      if (s && seen.at(-1) !== s) { seen.push(s); if (s === 'い') { await sleep(1200); await shot('D-learn'); } }
      if (now) { const pair = s + '→' + (k.replace(/[「」]/g, '') || '無'); if (heard.at(-1) !== pair) heard.push(pair); }
      if (i === 5) check('覚えている間は、録れない（わけが出る）', (await ev(`document.querySelector('.lv-rec').disabled`)) && (await notes()).some((x) => x.includes('覚え終わると')), (await notes()).join(' / '));
      await sleep(50);
    }
    check('「あ」→「い」→「う」→「え」→「お」→「静かに」の順に、大きな字で出る', seen.join('') === 'あいうえお静かに', `${seen.join('・')}（録っている間に、標準の見本で聞こえた字: ${heard.join(' ')}）`);
    const said = (await notes()).join(' / '); const marks = await text('.lv-marks');
    check('終わると「あなたの声に合わせました」と、聞き分けの印', said.includes('あなたの声に合わせました') && (marks.match(/○/g) ?? []).length >= 4, `${said}・${marks}`);
    await shot('D-learned');
    const saved = await ev(`Object.keys(localStorage).filter((k) => /voice/.test(k)).join()`);
    check('覚えた声が残る・「標準に戻す」が出る', saved !== '' && (await text('=標準に戻す')) !== '', saved);
    await press('=標準に戻す');
    check('標準に戻せる', (await notes()).some((s) => s.includes('標準に戻しました')) && (await text('=標準に戻す')) === '' && (await text('=自分の声を覚える…')) !== '');
    await press('=自分の声を覚える…'); await sleep(500); await key('Escape');
    check('覚えている途中の Esc は、覚えるのをやめるだけ（欄は開いたまま）', (await phase()) === 'idle' && (await ev(`document.querySelector('.lv-learn').hidden`)) && (await ev(`!document.querySelector('.lv-rec').disabled`)));
    voice(FAST);
  });

  await step('E', '偽のカメラと偽の AI サーバ: 顔の向きが動く', async () => {
    await openPanel();
    await use('camera');
    await waitFor(`/枚\\/秒/.test(document.querySelector('.lv-state').textContent)`, 10000, '顔を見ている');
    await sleep(1600);
    const rate = await text('.lv-state');
    check('許しを求める前に、AI サーバを確かめる・顔を読んでいる枚数が出る', face.status >= 1 && face.jpeg > 5 && face.jpeg === face.frames && /^\d+ 枚\/秒・顔を見ています$/.test(rate), `${rate}・送った絵 ${face.frames} 枚`);
    const pic = await ev(`(() => { const v = document.querySelector('.lv-screen video'), r = v.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), flip: new DOMMatrix(getComputedStyle(v).transform).a, on: v.readyState >= 2 && v.videoWidth > 0 }; })()`);
    check('自分の映像が 160×120 で、鏡のように出る', pic.w === 160 && pic.h === 120 && pic.flip === -1 && pic.on, JSON.stringify(pic));
    check('「映像は、この PC の外へ出ません。保存もしません」が出ている・「正面」の案内が出ている', (await ev(`document.querySelector('.lv').innerText.replace(/\\s/g, '')`)).includes('映像は、このPCの外へ出ません。保存もしません') && (await notes()).some((s) => s.includes('正面を向いて、力を抜いて押してください')));
    await shot('E-camera');
    await press('=正面を覚える'); await sleep(300);
    const learn = [await text('.lv-num'), await text('=やめる'), await ev(`document.querySelector('.lv-rec').disabled`)];
    check('数えている間は録れない・ボタンは「やめる」', /^[32]$/.test(learn[0]) && learn[1] === 'やめる' && learn[2], learn.join('・'));
    await waitFor(`[...document.querySelectorAll('.lv .lv-note')].some((e) => e.textContent.includes('正面を覚えました'))`, 10000, '正面を覚えた');
    const calib = await ev(`JSON.parse(localStorage.getItem('assetmaker.live.calib') ?? '{}')`);
    check('機械ごとに覚える（localStorage）', Object.keys(calib).length === 1 && Object.values(calib)[0].version === 1, Object.keys(calib).map((k) => k.slice(0, 8)).join());
    await sleep(500); await grab('front');
    face.look = () => ({ yaw: 22 }); await sleep(900); await grab('right');
    face.look = () => ({ yaw: -22 }); await sleep(900); await grab('left');
    face.look = () => ({ roll: 20 }); await sleep(900); await grab('tilt');
    face.look = () => ({ shapes: { eyeBlinkLeft: 0.9, eyeBlinkRight: 0.9 } }); await sleep(900); await grab('blink');
    face.look = () => ({ shapes: { jawOpen: 0.6 } }); await sleep(900); await grab('mouth'); const from = await text('.lv-mouth');
    const d = {}; for (const k of ['right', 'left', 'tilt', 'blink', 'mouth']) d[k] = await diff('front', k);
    check('顔を向けた方・かしげ・まばたき・口が、絵に出る', Object.values(d).every((n) => n > 15) && (await diff('right', 'left')) > 60 && from.startsWith('口は、カメラで動いています'), `${JSON.stringify(d)}・${from}`);
    face.look = null; await waitFor(`document.querySelector('.lv-state').textContent === '顔が見えません'`, 4000, '「顔が見えません」');
    front(); await sleep(800);
    face.down = true; await waitFor(`document.querySelector('.lv-state').textContent === '顔を読めていません'`, 8000, '読めない知らせ'); const broke = await notes(); await shot('E-down');
    face.down = false; await waitFor(`document.querySelector('.lv-state').textContent.includes('顔を見ています')`, 8000, 'また読める');
    check('途中で AI サーバが落ちたら、理由を出す。カメラは開いたまま、直れば自分で戻る', broke.some((s) => s.startsWith('!') && s.includes('AI サーバ')) && (await useOn('camera')) && (await alive()).tracks === 1 && (await notes()).every((s) => s[0] !== '!'), broke.join(' / '));
    // 1 枚を読むのに 1.3 秒かかる・返事が途切れる
    const states = async (ms) => { const out = new Set(); for (const from = Date.now(); Date.now() - from < ms; await sleep(40)) out.add(await text('.lv-state')); return [...out]; };
    face.delay = 1300; await sleep(1500); const slow = await states(4500);
    check('読むのが遅くても、顔が在れば「見えません」とは出さない', slow.length > 0 && slow.every((s) => s.endsWith('顔を見ています')), slow.join(' / '));
    face.look = null; await waitFor(`document.querySelector('.lv-state').textContent === '顔が見えません'`, 8000, '遅くても「顔が見えません」'); front();
    answer(); await waitFor(`document.querySelector('.lv-state').textContent.includes('枚/秒')`, 8000, 'いつもの速さ');
    face.held = []; const cutoff = new Set(); for (const from = Date.now(); Date.now() - from < 5000; await sleep(40)) cutoff.add(await text('.lv-state')); await shot('E-wait'); answer();
    await waitFor(`document.querySelector('.lv-state').textContent.includes('枚/秒')`, 8000, 'また読める');
    check('返事が途切れたら、「見えません」ではなく、返事を待っている事を出す・来れば戻る', [...cutoff].at(-1) === '顔を読む係の返事を待っています…' && ![...cutoff].includes('顔が見えません'), [...cutoff].join(' / '));
    // 正面を覚える: 1 秒に 2 枚くらいしか読めない・顔が見えないまま・途中で AI サーバが落ちる
    const over = (what) => waitFor(`!!${Q('=正面を覚える')}`, 40000, what); const kept = () => ev(`Object.keys(JSON.parse(localStorage.getItem('assetmaker.live.calib') ?? '{}')).length`);
    await ev(`localStorage.removeItem('assetmaker.live.calib'); true`); face.delay = 400;
    await press('=正面を覚える'); await waitFor(`[...document.querySelectorAll('.lv .lv-note')].some((e) => /あと \\d+ 枚/.test(e.textContent))`, 15000, 'あと何枚か'); const left = await notes(); await shot('E-learn');
    await over('覚え終わる'); const late = await notes();
    check('読むのが遅い PC でも、15 枚に届くまで続けて、正面を覚えられる（あと何枚かを出す）', late.some((s) => s === '正面を覚えました') && (await kept()) === 1, `${left.join(' / ')} → ${late.join(' / ')}`);
    answer(); face.look = null; await press('=正面を覚える'); await over('あきらめる'); const none = await notes(); front();
    check('顔が見えないままなら、待ち続けずに、わけを出す（前に覚えた正面は残る）', none.some((s) => s.startsWith('!') && s.includes('顔の見えたコマが足りませんでした（0 枚）')) && (await kept()) === 1, none.join(' / '));
    await waitFor(`document.querySelector('.lv-state').textContent.includes('顔を見ています')`, 8000, 'また見ている');
    await press('=正面を覚える'); await sleep(800); face.down = true; await over('やめる'); const cut = await notes(); face.down = false;
    check('覚えている途中で AI サーバが落ちたら、「コマが足りない」ではなく、その理由を出す', cut.some((s) => s.startsWith('!') && s.includes('AI サーバに接続できません')) && cut.every((s) => !s.includes('コマが足りません')), cut.join(' / '));
    await waitFor(`document.querySelector('.lv-state').textContent.includes('顔を見ています')`, 8000, 'また読める');
    await sleep(500);
    await startRec(); await sleep(500); face.look = () => ({ yaw: 22 }); await sleep(900); face.look = () => ({ yaw: -22 }); await sleep(900);
    await key('r'); await made();
    const m = await motion((await motions())[0].id); const tx = trackOf(m, 'faceTurn', 'tx').map((k) => k.v);
    check('録った動きの顔の向きは、鏡のとおり（その人の右 = 画面の右が先・左が後）', tx.indexOf(Math.max(...tx)) < tx.indexOf(Math.min(...tx)) && Math.max(...tx) > 0.5 && Math.min(...tx) < -0.5, tx.join(' '));
    const n = face.frames; await sleep(600); const a = await alive();
    check('閉じると、カメラが止まり、読む係も終わる（もう 1 枚も送らない）', a.tracks === 0 && face.stops >= 1 && face.frames === n, `${JSON.stringify(a)}・止めた ${face.stops} 回`);
    face.available = false; face.reason = '顔を読む部品（mediapipe）が入っていません';
    await press('=もう一度録る'); await inPhase('idle'); await sleep(300);
    check('「もう一度録る」で、前のカメラが使えなければ、数え始めずに理由を出す（前の物は残る）', (await phase()) === 'idle' && (await notes()).some((s) => s.startsWith('!') && s.includes('mediapipe')) && (await useOn('hand')) && !(await useOn('camera')) && (await motions()).length === 1, (await notes()).join(' / '));
    face.available = true; await use('camera'); await waitFor(`document.querySelector('.lv-state').textContent.includes('枚/秒')`, 8000, '顔を見ている'); const before = face.stops;
    await unplug('video'); await sleep(400); const sent = face.frames; await sleep(400);
    check('カメラが抜けたら、理由を出してカメラだけを切る（読む係も止める・もう送らない）', !(await useOn('camera')) && (await useOn('hand')) && (await notes()).some((s) => s.startsWith('!') && s.includes('カメラ')) && (await alive()).tracks === 0 && face.stops > before && face.frames === sent, (await notes()).join(' / '));
    await press('=閉じる');
    await setView({ playing: false });
  });

  await step('F', '使えない時: 理由と、次にする事', async () => {
    await openPanel();
    const camera = async () => { await use('camera'); return (await notes()).filter((s) => s[0] === '!').join(' / '); };
    await ev(`localStorage.setItem('assetmaker.aiUrl', '${DEAD_AI}'); true`);
    const off = await camera();
    check('AI サーバが居ない: 理由と、設定のしかたの在りか・カメラは求めない', off.includes('AI サーバに接続できません') && off.includes('ai-server/README.md の「準備と起動」') && (await ev(`window.__e.gum.length`)) === 0 && !(await useOn('camera')), off);
    await shot('F-offline');
    await ev(`localStorage.setItem('assetmaker.aiUrl', '${AI}'); true`);
    Object.assign(face, { available: false, reason: '顔を読む部品（mediapipe）が入っていません' });
    const none = await camera();
    check('顔を読む部品が無い: サーバの言う理由と、README の「顔を読む」', none.includes('mediapipe') && none.includes('「顔を読む」') && (await ev(`window.__e.gum.length`)) === 0, none);
    face.available = true;
    await allow('denied');
    const no = await camera();
    check('カメラの許しが出ない: 何を押せばよいか', no.includes('カメラを使う許しが出ていません') && no.includes('アドレスバー') && !(await useOn('camera')), no);
    await use('mic');
    const no2 = (await notes()).filter((s) => s[0] === '!');
    check('マイクの許しが出ない: 何を押せばよいか', no2.some((s) => s.includes('マイクを使う許しが出ていません')) && !(await useOn('mic')), no2.join(' / '));
    await shot('F-denied');
    await ev(`window.__e.fail = 'NotFoundError'; true`); await allow('granted');
    await use('mic');
    check('機械が無い: つないで、もう一度', (await notes()).some((s) => s.includes('マイクが見つかりません')), (await notes()).join(' / '));
    await ev(`window.__e.fail = ''; true`);
    await aim(0.9, 0); await sleep(500);
    check('使えなくても、「手で」はそのまま使える・録れる', (await useOn('hand')) && (await ev(`!document.querySelector('.lv-rec').disabled`)) && (await alive()).tracks === 0);
    await use('mic');
    check('許しが出れば、押し直すだけで使える（前の文は消える）', (await useOn('mic')) && (await notes()).every((s) => !s.includes('マイクが見つかりません')) && (await alive()).tracks === 1);
    await press('.lv [data-use="mic"]'); await press('.lv [data-use="hand"]');
    check('何も選んでいなければ、録れない理由が出る', (await ev(`document.querySelector('.lv-rec').disabled`)) && (await notes()).some((s) => s.includes('「使う物」から、1 つ選んでください')), (await notes()).join(' / '));
  });

  await step('G', 'どの閉じ方でも、カメラ・マイク・読む係を放す', async () => {
    const all = async () => { await openPanel(); await use('mic'); await use('camera'); await press('.lv-fold:nth-of-type(2) summary').catch(() => {}); await ev(`(() => { const f = [...document.querySelectorAll('.lv-fold')].find((x) => x.textContent.includes('配信用')); f.open = true; return true; })()`); await press('=窓を開く'); await waitFor(`document.querySelector('.lv-state').textContent.includes('枚/秒')`, 8000, '顔を見ている'); };
    const ways = [
      ['［閉じる］', () => press('=閉じる')],
      ['Esc', () => key('Escape')],
      ['ほかの作業画面（Alt+1）', async () => { await altKey('Digit1'); await waitFor(`document.getElementById('app').dataset.ws !== 'rig'`, 5000, 'Alt+1'); }],
      ['ほかの段（④）', () => press('.rig-sec[data-step="4"] > summary')],
      ['キャラクターを閉じる', async () => { await press('.rig-more'); await press('.rig-menu .rig-mi:last-child'); await sleep(300); if (await ev(`!!document.querySelector('.rig-confirm[open]')`)) await press('.rig-confirm [data-v="yes"]'); }],
      ['録っている途中のページ離れ', null],
    ];
    for (const [name, leave] of ways) {
      await reset(); await all();
      const before = await alive();
      if (before.tracks !== 2 || before.audio !== 1 || before.clocks !== 1 || before.windows !== 1) check(`${name}: 開いている間は、2 つの機械と裏の係と窓が生きている`, false, JSON.stringify(before));
      let a;
      if (leave) {
        await leave(); await sleep(400); a = await alive();
      } else {
        await startRec(); await sleep(400);
        const l = once('Page.loadEventFired'); await send('Page.reload'); await Promise.race([l, sleep(20000)]); await sleep(500);
        a = JSON.parse(await ev(`localStorage.getItem('e2e.alive') ?? '{}'`));
      }
      if (name.startsWith('ほかの作業')) { await altKey('Digit0'); await waitFor(`document.getElementById('app').dataset.ws === 'rig'`, 5000, 'Alt+0'); await sleep(300); } // 隠れているステージは目印を書き直さないので、戻ってから見る
      const n = face.frames; const live = leave && (await data('live')); await sleep(500);
      check(`${name}: 生きている機械 0・音の部品 0・裏の係 0・窓 0・読む係を止めた・もう送らない`, a.tracks === 0 && a.audio === 0 && a.clocks === 0 && a.windows === 0 && a.got === 2 && face.stops >= 1 && face.frames === n && (!leave || (live === '0' && (await ev(`!document.querySelector('.lv-panel, .lv-cover')`)))), `${JSON.stringify(a)}・止めた ${face.stops} 回`);
      if (!leave) { await altKey('Digit0'); await waitFor(`document.getElementById('app').dataset.ws === 'rig' && !!window.__am?.rig?.debug`, 15000, '10 の読み込み'); }
    }
    // 録っている途中で離れた時だけ、録った物が残らない事を知らせる
    const LOST = '録っている途中で画面を移ったので、録った物は残っていません', told = () => ev(`[...document.querySelectorAll('#toast')].filter((x) => !x.hidden && x.textContent.includes(${JSON.stringify(LOST)})).length`);
    const during = [...ways.slice(2, 5).map(([name, leave]) => [name, leave, 1]), ['セリフの欄を開く', () => press('.rm-voice-open'), 1], ['Esc（捨てる）', () => key('Escape'), 0], ['［閉じる］', () => press('=閉じる'), 0]];
    for (const [name, leave, say] of during) {
      await reset(); await ev(`document.getElementById('toast').hidden = true`); await openPanel(); await use('mic'); const had = (await motions()).length; await startRec(); await sleep(400);
      await leave(); await sleep(400); const a = await alive(), n = await told();
      if (name.startsWith('ほかの作業')) { await altKey('Digit0'); await waitFor(`document.getElementById('app').dataset.ws === 'rig'`, 5000, 'Alt+0'); await sleep(300); }
      const now = await ev(`${D}.store.character ? ${D}.store.motions.length : -1`);
      check(`録っている途中に ${name}: ${say ? '機械をすぐ放して、残っていない事を知らせる' : '今までどおり、知らせは出さない'}`, n === say && (now === had || name.startsWith('キャラ')) && (name.startsWith('Esc') || (a.tracks === 0 && a.audio === 0)), `${n} 回・動き ${had} → ${now}・${JSON.stringify(a)}`);
    }
    await reset(); await ev(`document.getElementById('toast').hidden = true`); await openPanel(); await press('.rig-sec[data-step="4"] > summary'); await sleep(300);
    check('録っていない時に段を移っても、知らせは出さない', (await told()) === 0 && await ev(`!document.querySelector('.lv-panel')`));
    await reset(); await openPanel();
    await ev(`window.__e.wait = 1200; true`);
    await press('.lv [data-use="mic"]'); await sleep(300);
    check('許しを待っている間は、録れない（わけが出る）', (await ev(`document.querySelector('.lv-rec').disabled`)) && (await notes()).some((s) => s.includes('用意ができると、録れます')), (await notes()).join(' / '));
    await press('=閉じる'); await sleep(1600);
    const late = await alive();
    check('許しを待っている間に閉じても、後から開いた機械をすぐ放す', late.got === 1 && late.tracks === 0 && late.audio === 0, JSON.stringify(late));
    await ev(`window.__e.wait = 0; true`);
  });

  await step('H', '今の動きに重ねる・1 手で戻る', async () => {
    voice(FAST);
    await press('=歩き');
    const base = await ev(`(() => { const a = ${D}.animations().find((x) => x.id === ${D}.store.view.animId); return JSON.parse(JSON.stringify({ id: a.id, name: a.name, duration: a.duration, loop: a.loop, legs: a.tracks.filter((t) => /^(leg|foot)/.test(t.bone)) })); })()`);
    await openPanel();
    await press('=今の動きの上に');
    check('「今の動きの上に」を選ぶと、録った物の行き先も「重ねる」になる（説明つき）', (await ev(`[...document.querySelectorAll('.lv .seg [aria-checked="true"]')].map((b) => b.textContent).join()`)).includes('今の動きの上に') && (await ev(`document.querySelector('.lv').innerText.replace(/\\s/g, '')`)).includes('「歩き」を複製して、重ねます'));
    await sleep(200); await grab('w1'); await sleep(base.duration * 400); await grab('w2');
    check('演じている間も、歩きが動いている', (await diff('w1', 'w2')) > 100, `違う画素 ${await diff('w1', 'w2')}`);
    await startRec(); await aim(0.9, 0); await sleep(1500); await shot('H-over'); await aim(-0.9, 0); await sleep(base.duration * 1000); await key('r'); await made();
    const list = await motions(); const m = await motion(list[0].id);
    const cyc = m.duration / base.duration;
    check('歩きを複製した動きが 1 つ増える（繰り返しのまま・録った長さより長い、歩きの何周か）', list.length === 1 && m.name === '歩き（演技）' && m.loop && Math.abs(cyc - Math.round(cyc)) < 1e-6 && cyc > 1 && (await noteText()).startsWith('「歩き」に重ねて、「歩き（演技）」を作りました'), `${m.duration} 秒 = ${cyc.toFixed(2)} 周・${await noteText()}`);
    const legs = m.tracks.filter((t) => /^(leg|foot)/.test(t.bone));
    check('足は歩きのまま・顔は演じた分', legs.length === base.legs.length && legs.every((t, i) => t.keys[0].v === base.legs[i].keys[0].v && t.keys.length > base.legs[i].keys.length) && trackOf(m, 'faceTurn', 'tx').some((k) => Math.abs(k.v) > 0.5));
    check('元の歩きは変わらない', (await ev(`JSON.stringify(${D}.animations().find((x) => x.id === '${base.id}').tracks.filter((t) => /^(leg|foot)/.test(t.bone)))`)) === JSON.stringify(base.legs));

    // 自分の動きに重ねる（音つき）→ 元に戻す・やり直すで、音も一緒に動く
    await openPanel(); await use('mic'); await press('=今の動きの上に');
    await startRec(); await aim(0, 0.9); await sleep(1500); await key('r'); await made();
    const m2 = await motion(m.id);
    check('自分の動きには、そのまま重ねる（増えない・同じ動き）', (await motions()).length === 1 && JSON.stringify(m2.tracks) !== JSON.stringify(m.tracks) && (await guide(m.id)) !== null && (await noteText()).startsWith('「歩き（演技）」に重ねました'), await noteText());
    await key('z', { mod: 2 });
    check('元に戻す 1 回で、重ねる前の動きに戻る・音も外れる', JSON.stringify((await motion(m.id)).tracks) === JSON.stringify(m.tracks) && (await guide(m.id)) === null);
    await key('y', { mod: 2 });
    check('やり直すと、動きも音も戻る', JSON.stringify((await motion(m.id)).tracks) === JSON.stringify(m2.tracks) && (await guide(m.id)) !== null);

    // もう音が在る動きに、また音つきで重ねる → 聞く
    await openPanel(); await use('mic'); await press('=今の動きの上に'); await press('.lv-dock .chk');
    await key('r'); await aim(0, -0.9); await sleep(1200); await key('r');
    await waitFor(`!!document.querySelector('.rig-confirm[open]')`, 10000, '音を入れ替えるかの確かめ');
    const ask = await text('.rig-confirm p'); await shot('H-ask'); const was = await guide(m.id);
    await press('.rig-confirm [data-v="no"]'); await made();
    check('もう音が敷いてある時は、入れ替えるか聞く・「今の音のまま」なら音は変わらない', ask.includes('もう音が敷いてあります') && JSON.stringify(await guide(m.id)) === JSON.stringify(was) && !(await noteText()).includes('音つき'), ask);
    const three = (await motion(m.id)).tracks; const lips = [m2, await motion(m.id)].map((x) => JSON.stringify(x.slotTracks));
    check('「今の音のまま」なら、口もその音のまま（敷かない声の口で上書きしない）・顔の向きは重なる', lips[0] === lips[1] && shapesOf(m2).length > 0 && JSON.stringify(three) !== JSON.stringify(m2.tracks), shapesOf(await motion(m.id)).join('・'));
    await press('=もう一度録る'); await inPhase('rec', 9000).catch(() => {});
    check('重ねた物の「もう一度録る」は、重ねる前に戻してから録る', JSON.stringify((await motion(m.id)).tracks) !== JSON.stringify(three) && JSON.stringify((await motion(m.id)).tracks) === JSON.stringify(m2.tracks));
    await key('Escape'); await key('Escape');

    // 続けて 2 回（どちらも音つき）→ 2 回戻す・2 回やり直す
    const first = await guide(m.id);
    await openPanel(); await use('mic'); await press('=今の動きの上に'); await key('r'); await aim(0, 0.9); await sleep(2600); await key('r');
    await waitFor(`!!document.querySelector('.rig-confirm[open]')`, 10000, '音を入れ替えるかの確かめ'); await press('.rig-confirm [data-v="yes"]'); await made(); await setView({ playing: false });
    const last = await guide(m.id); const steps = []; for (const k of ['z', 'z', 'y', 'y']) { await key(k, { mod: 2 }); steps.push(await guide(m.id)); }
    check('2 回続けて重ねたら、2 回戻すと音の無い初めの動きに・2 回やり直すと後の音に戻る', first.seconds !== last.seconds && JSON.stringify(steps) === JSON.stringify([first, null, first, last]) && JSON.stringify((await motion(m.id)).tracks) !== JSON.stringify(m2.tracks), steps.map((x) => (x ? x.seconds.toFixed(2) : 'なし')).join(' → '));

    // 1 回きりの動きの上で、その動きより長く録る
    await setView({ animId: 'bow', playing: true });
    const bow = await ev(`${D}.animations().find((x) => x.id === 'bow').duration`), at = () => ev(`${D}.stage.time()`);
    await openPanel(); await press('=今の動きの上に'); await startRec(); await aim(0.6, 0); await sleep(bow * 1000 + 600);
    const held = [await at()]; await sleep(300); held.push(await at());
    await key('r'); await made();
    const bowed = await motion(await ev(`${D}.store.view.animId`));
    check('1 回きりの動きの上で長く録る: 録っている間も、録った物と同じに、終わりの姿勢で止まる', held.every((t) => Math.abs(t - bow) < 1e-6) && bowed.duration > bow + 0.4 && !bowed.loop, `${held.map((t) => t.toFixed(2)).join('・')} / ${bow} 秒・録った物 ${bowed.duration.toFixed(2)} 秒`);
    await setView({ playing: false });
  });

  await step('H2', '輪より長く演じる: 終わりまで残る', async () => {
    voice(FAST);
    const id = await ev(`(() => { const d = ${D}, src = d.animations().find((a) => a.name === '待機'), k = 10.5 / src.duration, m = { ...structuredClone(src), id: 'user-e2e0h002', name: '長い輪', builtin: false, baseId: src.id, duration: 10.5 }; for (const t of m.tracks) for (const x of t.keys) x.t *= k; d.store.addMotion(m, '用意'); d.store.setView({ animId: m.id, playing: true }); return m.id; })()`);
    await openPanel(); await use('mic'); await press('=今の動きの上に');
    await startRec(); await sleep(11000); await aim(0.9, 0); await sleep(1500); await key('r'); await made(); await setView({ playing: false });
    const m = await motion(id), g = await guide(id), last = m.slotTracks.find((s) => s.slot === 'mouth').tags.filter((k) => k.tag === 'open').at(-1).t;
    check('10.5 秒の輪に 12 秒あまり演じる: 録った分の終わりまで、口も顔の向きも音も残る・繰り返しは切れる', m.duration > 12 && !m.loop && g.seconds <= m.duration + 1e-6 && last > m.duration - 1 && Math.abs(trackOf(m, 'faceTurn', 'tx').findLast((k) => k.t < m.duration - 0.3).v) > 0.3, `${m.duration.toFixed(2)} 秒・音 ${g.seconds.toFixed(2)} 秒・終わりの口 ${last.toFixed(2)} 秒`);
    check('知らせに、できた動きの長さと「繰り返しを切りました」', (await noteText()) === `「長い輪」に重ねました（${m.duration.toFixed(1)} 秒・音つき）。繰り返しを切りました`, await noteText());
  });

  await step('H3', '録る先: 録り始めた時の動きのまま（選びが替わっても・消えても・ほかで声ができても）', async () => {
    voice(FAST);
    const add = (id2, name) => ev(`(() => { const d = ${D}, src = d.animations().find((a) => a.name === '待機'); d.store.addMotion({ ...structuredClone(src), id: '${id2}', name: '${name}', builtin: false, baseId: src.id }, '用意'); return true; })()`);
    const place = () => ev(`[...document.querySelectorAll('.lv-panel p')].map((e) => e.textContent).find((s) => /重ねます|足します/.test(s)) ?? ''`);
    const headOf = (m) => JSON.stringify(trackOf(m, 'faceTurn', 'tx'));
    await add('user-e2e0a001', 'わたしの A'); await add('user-e2e0a002', 'わたしの B'); await setView({ animId: 'user-e2e0a001', playing: true });
    const b0 = JSON.stringify(await motion('user-e2e0a002')), a0 = headOf(await motion('user-e2e0a001'));
    await openPanel(); await press('=今の動きの上に'); await startRec(); await aim(0.9, 0); await sleep(500);
    await setView({ animId: 'user-e2e0a002' }); await sleep(300); const said = await place(); await aim(-0.9, 0); await sleep(500); await key('r'); await made(); await setView({ playing: false });
    check('録っている間に別の動きを選んでも、録り始めた時の動きに重ねる', said.includes('わたしの A') && headOf(await motion('user-e2e0a001')) !== a0 && JSON.stringify(await motion('user-e2e0a002')) === b0 && (await motions()).length === 2 && (await noteText()).startsWith('「わたしの A」に重ねました'), `${said} / ${await noteText()}`);

    await setView({ animId: 'user-e2e0a002', playing: true });
    await openPanel(); await press('=今の動きの上に'); await startRec(); await aim(0.9, 0); await sleep(600);
    await ev(`${D}.store.removeMotion('user-e2e0a002', ''); true`); await sleep(300); await aim(-0.9, 0); await sleep(400); const still = await phase(); await key('r'); await made(); await setView({ playing: false });
    const l = await motions(), left = await motion(l.at(-1).id);
    check('録っている間に、重ねる動きが消えても、録った物は新しい動きとして残る・知らせる', still === 'rec' && l.length === 2 && left.name === '演じた動き 1' && trackOf(left, 'faceTurn', 'tx').some((k) => Math.abs(k.v) > 0.5) && (await noteText()).includes('重ねる動きが無くなったので、新しい動きにしました'), `${still}・${l.map((m) => m.name).join('・')}・${await noteText()}`);

    // 頼んであった声が、録っている間にできる
    engine.on = true; await setView({ animId: 'user-e2e0a001', playing: true }); await press('.rm-voice-open'); await waitFor(`document.querySelector('.rm-voice-style')?.disabled === false`, 8000, '話者');
    await press('.rm-voice-text'); await send('Input.insertText', { text: 'あいうえお' }); await press('.rm-voice-make'); for (let i = 0; i < 50 && !engine.held.length; i++) await sleep(60);
    await openPanel(); await press('=今の動きの上に'); await startRec(); await aim(0.9, 0); await sleep(400);
    for (const f of engine.held.splice(0)) f(); await waitFor(`${D}.store.motions.some((m) => m.name === 'セリフ: あいうえお')`, 8000, 'セリフの動き'); await sleep(200); engine.on = false;
    const v = await view(), at = await phase(), toast = await ev(`document.getElementById('toast').textContent`);
    check('録っている間に声ができても、動きが増えて知らせが出るだけ（選び・スタジオ・録りは替わらない）', v.animId === 'user-e2e0a001' && !v.studio && v.playing && at === 'rec' && toast.startsWith('「セリフ: あいうえお」を作りました') && (await place()).includes('わたしの A'), `${v.animId}・スタジオ ${v.studio}・${at}・${toast}`);
    const talk = JSON.stringify(await motion((await motions()).find((m) => m.name === 'セリフ: あいうえお').id)); await key('r'); await made(); await setView({ playing: false });
    check('録った物は、できたセリフの動きに入らない', JSON.stringify(await motion((await motions()).find((m) => m.name === 'セリフ: あいうえお').id)) === talk && (await noteText()).startsWith('「わたしの A」に重ねました'), await noteText());
  });

  await step('I', '配信用の窓', async () => {
    await openPanel();
    await ev(`(() => { const f = [...document.querySelectorAll('.lv-fold')].find((x) => x.textContent.includes('配信用')); f.querySelector('summary').scrollIntoView({ block: 'center' }); return true; })()`);
    const sum = await ev(`(() => { const s = [...document.querySelectorAll('.lv-fold summary')].find((x) => x.textContent.includes('配信用')), r = s.getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2 }; })()`);
    await clickAt(sum.x, sum.y);
    await press('=窓を開く');
    const W = 'window.__e.opened.at(-1)'; const WC = `${W}.document.querySelector('canvas')`;
    await waitFor(`${WC}?.width > 100`, 5000, '窓に絵');
    await sleep(500);
    const px = (x, y) => ev(`(() => { const c = ${WC}, d = c.getContext('2d').getImageData(Math.round(c.width * ${x}), Math.round(c.height * ${y}), 1, 1).data; return [...d].join(); })()`);
    const drawn = () => ev(`(() => { const c = ${WC}, d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0, h = 0; for (let i = 0; i < d.length; i += 4) { if (!(d[i] === 0 && d[i + 1] === 255 && d[i + 2] === 0)) n++; h = Math.imul(h ^ d[i] ^ (d[i + 1] << 8) ^ (d[i + 2] << 16), 16777619); } return { n, h: h >>> 0, all: d.length / 4 }; })()`);
    const w = await ev(`({ title: ${W}.document.title, w: ${W}.innerWidth, h: ${W}.innerHeight, els: ${W}.document.body.children.length })`);
    const d1 = await drawn();
    check('題のある小窓が開き、canvas 1 枚に、緑の上のキャラクターが写る', w.title === 'アセットメーカー（配信用）' && w.els === 1 && (await px(0.02, 0.02)) === '0,255,0,255' && d1.n > d1.all * 0.03 && d1.n < d1.all * 0.9, `${w.w}×${w.h}・絵の画素 ${((100 * d1.n) / d1.all).toFixed(1)}%`);
    await aim(0.9, 0.3); await sleep(700);
    const d2 = await drawn();
    check('演じると、窓の絵も動く', d2.h !== d1.h);
    const inWindow = (type) => ev(`${W}.dispatchEvent(new (${W}.KeyboardEvent)('${type}', { code: 'KeyA', key: 'a', bubbles: true })); true`);
    await inWindow('keydown'); await sleep(100); const held = await pressed('a'); await inWindow('keyup'); await sleep(100);
    check('小窓を前に出していても、同じキーが効く', held && !(await pressed('a')));
    writeFileSync(join(opt.out, 'I-window.png'), Buffer.from((await ev(`${WC}.toDataURL('image/png')`)).split(',')[1], 'base64'));
    await press('=青'); await sleep(300); const blue = await px(0.02, 0.02);
    await press('=白'); await sleep(300); const white = await px(0.02, 0.02);
    await press('=透明'); await sleep(300); const clear = await px(0.02, 0.02);
    check('背景: 青・白・透明（本当に透明）', blue === '0,0,255,255' && white === '255,255,255,255' && clear === '0,0,0,0', `${blue} / ${white} / ${clear}`);
    await ev(`${W}.close(); true`); await sleep(500);
    check('小窓の側で閉じると、ボタンが「窓を開く」に戻る', (await text('=窓を開く')) !== '' && (await data('mirrors')) === '0', await data('mirrors'));
    await press('=窓を開く'); await waitFor(`${WC}?.width > 100`, 5000, '窓に絵'); await ev(`${W}.location.reload(); true`); await sleep(1000);
    check('小窓を読み直すと（F5）、白い窓を残さずに閉じ、ボタンも戻る', (await alive()).windows === 0 && (await text('=窓を開く')) !== '' && (await data('mirrors')) === '0', JSON.stringify(await alive()));
    await press('=窓を開く'); await waitFor(`${WC}?.width > 100`, 5000, 'もう一度開いた窓に絵');
    await press('=閉じる'); await sleep(300);
    check('演じるのを止めると、小窓も閉じる', (await alive()).windows === 0 && (await data('mirrors')) === '0');
    await openPanel(); await ev(`(() => { [...document.querySelectorAll('.lv-fold')].find((x) => x.textContent.includes('配信用')).open = true; window.__e.block = true; return true; })()`);
    await press('=窓を開く');
    check('窓が開けない時は「ブラウザの設定で、ポップアップを許してください」', (await notes()).some((s) => s.includes('ブラウザの設定で、ポップアップを許してください')), (await notes()).join(' / '));
    check('覚えた背景（透明）が残っている', (await ev(`document.querySelector('.lv [data-v="clear"]').getAttribute('aria-checked')`)) === 'true');
  });

  await step('J', '撮った動画から作る', async () => {
    voice(FAST);
    const wav = readFileSync(WAV).toString('base64');
    // 動画を、ページの中で録って作る（映像 = 動く四角・音 = 偽の声）。長さの書かれていない WebM になる
    const b64 = await ev(`(async () => {
      const bin = atob('${wav}'), u = new Uint8Array(bin.length); for (let i = 0; i < u.length; i++) u[i] = bin.charCodeAt(i);
      const ac = new AudioContext(), buf = await ac.decodeAudioData(u.buffer), out = ac.createMediaStreamDestination(), src = ac.createBufferSource(); src.buffer = buf; src.connect(out);
      const c = document.createElement('canvas'); c.width = 320; c.height = 240; const g = c.getContext('2d'); let n = 0, on = true; c.style.cssText = 'position:fixed;left:0;top:0;width:64px;height:48px;z-index:9999'; document.body.append(c); // 画面に載っていない canvas は、コマを出さないことがある
      const draw = () => { g.fillStyle = '#456'; g.fillRect(0, 0, 320, 240); g.fillStyle = '#fc9'; g.fillRect(60 + (n++ % 120), 60, 90, 110); if (on) requestAnimationFrame(draw); }; draw();
      const rec = new MediaRecorder(new MediaStream([...c.captureStream(24).getTracks(), ...out.stream.getTracks()]), { mimeType: 'video/webm;codecs=vp8,opus' }), parts = []; rec.ondataavailable = (e) => parts.push(e.data);
      rec.start(); src.start(); await new Promise((r) => setTimeout(r, 3000)); const end = new Promise((r) => { rec.onstop = r; }); rec.stop(); await end; on = false; c.remove(); await ac.close();
      const b = new Uint8Array(await new Blob(parts).arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return btoa(s); })()`, true);
    const file = join(opt.out, '自撮り.webm'); writeFileSync(file, Buffer.from(b64, 'base64'));
    if (b64.length < 10000) throw new Error(`偽の動画が作れていません（${b64.length} 文字）`);
    await openPanel();
    const sum = `[...document.querySelectorAll('.lv-fold summary')].find((x) => x.textContent.includes('撮った動画'))`;
    await ev(`${sum}.scrollIntoView({ block: 'center' }); true`); const s = await ev(`(() => { const r = ${sum}.getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2 }; })()`); await clickAt(s.x, s.y);
    check('正面をまだ覚えていなければ「覚えた正面」は選べない（わけが出る）', (await ev(`document.querySelector('.lv [data-v="kept"]').disabled`)) && (await ev(`document.querySelector('.lv').innerText.replace(/\\s/g, '')`)).includes('済ませると選べます'));
    await shot('J-open');
    // 途中でやめる
    face.look = (n) => ({ yaw: n < 30 ? 0 : 20 });
    chooserFile = file; await press('=動画を選ぶ…');
    await waitFor(`/顔を読んでいます \\d+%/.test(document.querySelector('.rig-sec[data-step="3"] .rig-busy-text').textContent)`, 20000, '進み');
    const box = await ev(`(() => { const b = document.querySelector('.rig-sec[data-step="3"] .rig-busy'); const r = b.getBoundingClientRect(); return { shown: b.getClientRects().length > 0, inView: r.top >= 0 && r.bottom <= innerHeight + 1 }; })()`);
    await shot('J-reading');
    check('進みと「中止」が出る（見える所に）', box.shown && box.inView, JSON.stringify(box));
    await press('.rig-sec[data-step="3"] .rig-busy .btn'); await inPhase('idle');
    const n = face.frames; await sleep(500);
    check('中止で、読むのが止まる・何も増えない', (await motions()).length === 0 && face.frames === n && (await notes()).some((x) => x.includes('やめました')), (await notes()).join(' / '));
    // 最後まで（カメラを使ったまま選ぶ → 読む係は 1 度に 1 つなので、カメラを先に放す）
    await use('camera'); await waitFor(`document.querySelector('.lv-state').textContent.includes('枚/秒')`, 8000, '顔を見ている'); const live = (await alive()).tracks;
    chooserFile = file; await press('=動画を選ぶ…'); await inPhase('making', 5000); await sleep(150); const freed = (await alive()).tracks === 0 && !(await useOn('camera'));
    check('カメラを使ったまま動画を選ぶと、カメラを放してから読む', live === 1 && freed, `${live} → ${(await alive()).tracks}`);
    await press('.rig-sec[data-step="3"] .rig-busy .btn'); await inPhase('idle');
    face.frames = 0; face.stops = 0; const t0 = Date.now();
    chooserFile = file; await press('=動画を選ぶ…'); await made(120000);
    const list = await motions(); const m = await motion(list[0].id); const g = await guide(m.id); const tx = trackOf(m, 'faceTurn', 'tx');
    const at = (t) => { const i = tx.findIndex((k) => k.t >= t); return i < 0 ? tx.at(-1)?.v ?? 0 : tx[i].v; };
    check('動きが 1 つ増える（動画の長さ・24 枚/秒で読んだ）', list.length === 1 && Math.abs(face.frames / 24 - m.duration) < 0.1 && m.duration > 2.5, `${m.duration} 秒・${face.frames} 枚・${((Date.now() - t0) / 1000).toFixed(1)} 秒かかった`);
    check('初めの 1 秒が正面・その後は、その人の右（= 画面の右）を向く', Math.abs(at(0.5)) < 0.1 && at(2) > 0.5, `0.5 秒 ${at(0.5)}・2 秒 ${at(2)}`);
    check('口は動画の音から・音も敷かれる（名前はファイルの名前）', new Set(shapesOf(m)).size >= 2 && g?.name === '自撮り' && g.top > 0.05, `${shapesOf(m).join('・')}・${JSON.stringify(g)}`);
    check('読み終わると、読む係を止める・帯が消える', face.stops >= 1 && (await ev(`document.querySelector('.rig-sec[data-step="3"] .rig-busy').hidden`)));
    await setView({ playing: false });
    // 音が 0.6 秒遅れて始まる動画
    const loudAt = (x) => ev(`(() => { const g = ${D}.guide.get('${x}'), c = g.pcm.channels[0]; let top = 0; for (const v of c) top = Math.max(top, Math.abs(v)); return c.findIndex((v) => Math.abs(v) > top * 0.2) / 48000 + g.offset; })()`), openAt = (x) => x.slotTracks.find((q) => q.slot === 'mouth').tags.find((k) => k.tag === 'open').t;
    const lateFile = join(opt.out, '音の遅れた自撮り.webm'); writeFileSync(lateFile, lateSound(readFileSync(file), 600));
    await openPanel(); await ev(`${sum}.click(); true`); await frames(3); chooserFile = lateFile; await press('=動画を選ぶ…'); await made(120000); await setView({ playing: false });
    const m2 = await motion((await motions()).at(-1).id), by = [await loudAt(m2.id) - await loudAt(m.id), openAt(m2) - openAt(m)];
    check('音が 0.6 秒遅れて始まる動画: 声も口も 0.6 秒後ろに入る', Math.abs(by[0] - 0.6) < 0.03 && Math.abs(by[1] - 0.6) < 0.06, by.map((x) => x.toFixed(3)).join('・'));
    // 顔の写っていない・読めない動画
    face.look = null; const bad = join(opt.out, '壊れた.mp4'); writeFileSync(bad, 'これは動画ではありません');
    await openPanel(); await ev(`${sum}.click(); true`); await frames(3);
    chooserFile = bad; await press('=動画を選ぶ…'); await waitFor(`[...document.querySelectorAll('.lv .lv-bad')].some((e) => e.getClientRects().length)`, 20000, '失敗の文');
    check('読めない動画: 何を選べばよいか', (await notes()).some((x) => x.includes('この動画を読めませんでした') && x.includes('MP4 か WebM')), (await notes()).join(' / '));
    await shot('J-bad');
  });

  await step('K', 'キー: 日本語入力・入力中・メニュー・スタジオの同じ字', async () => {
    await ev(`(() => { const s = ${D}.store; s.addMotion({ version: 1, id: 'user-e2e00001', name: '試し', family: 'humanoid', views: ['front'], duration: 2, loop: true, tracks: [], builtin: false }, ''); s.setView({ animId: 'user-e2e00001', studio: true }); return true; })()`);
    await openPanel();
    await down('i'); await sleep(80); const i1 = await pressed('i'); await up('i'); await key('o');
    check('スタジオの I・O（再生範囲）より先に受ける', i1 && (await view()).range === null, JSON.stringify((await view()).range));
    await down('a', { ime: true }); await sleep(80); const ime = await pressed('a'); await up('a', { ime: true }); await sleep(80);
    check('日本語入力が入っていても、キーの場所で効く（key が Process）', ime && !(await pressed('a')));
    await key('r', { ime: true }); const counting = await phase(); await key('Escape', { ime: true });
    check('日本語入力のままの R・Esc も効く', counting === 'count' && (await phase()) === 'idle', `${counting} → ${await phase()}`);
    await down('e'); await sleep(60); await down('e', { repeat: true }); await ev(`window.dispatchEvent(new Event('blur')); true`); await sleep(80);
    check('窓を離れたら、押したままのキーを放す', !(await pressed('e'))); await up('e');
    await press('.rig-name'); await sleep(100);
    await down('a'); await sleep(80); const typed = await pressed('a'); await up('a'); await key('r');
    check('字を打つ所では効かない（名前の欄に A・R）', !typed && (await phase()) === 'idle');
    await key('Escape');
    check('名前の欄の Esc は、名前の欄だけを閉じる', (await phase()) === 'idle' && (await ev(`!document.querySelector('.rig-name-in')`)));
    await press('.rig-more'); await sleep(100); await key('Escape');
    check('`…` のメニューが開いている時の Esc は、メニューだけを閉じる', (await phase()) === 'idle' && (await ev(`document.querySelector('.rig-menu').hidden`)));
    await press('.rig-more'); await sleep(100); await key('r');
    check('メニューの中の字では、録り始めない', (await phase()) === 'idle'); await key('Escape');
    // マウスを使わずに: 盤 → Tab → ボタンを Space で押している間
    await ev(`${Q(PAD)}.focus(); true`); await down(' '); await sleep(80); const blink = await pressed('blink'); await up(' '); await sleep(60);
    await key('Tab'); const at = await ev(`document.activeElement?.dataset.hold ?? ''`);
    await down(' '); await sleep(80); const byKey = await pressed('a'); await up(' '); await sleep(60);
    check('キーボードだけで: 盤の Space で目を閉じ、Tab の先のボタンを Space で押している間、口が動く', blink && at === 'a' && byKey && !(await pressed('a')), `${blink}・${at}・${byKey}`);
    await key('Escape');
    check('閉じた後は、もう受けない（I は、スタジオの範囲になる）', (await phase()) === 'closed');
    // 欄を開いたまま動きを直し始めたら、欄を閉じる（演じている間は、関節をつかめない）
    await setView({ studio: false }); await openPanel(); const before = await phase(); await setView({ studio: true }); await sleep(150);
    check('欄を開いたままスタジオに入ると、演じる欄は閉じる', before === 'idle' && (await phase()) === 'closed', `${before} → ${await phase()}`);
  });

  await step('L', '5 つの幅 × ライト／ダーク', async () => {
    voice(FAST);
    await setView({ animId: await ev(`${D}.animations().find((a) => a.name === '歩き').id`) });
    const look = () => ev(`(() => {
      const root = document.querySelector('.lv-panel') ?? document.querySelector('.lv'), R = root.getBoundingClientRect(), bad = new Set();
      const show = (e) => (typeof e.className === 'string' && e.className ? e.className.split(' ').slice(-1)[0] : e.tagName.toLowerCase()) + '「' + (e.textContent || e.getAttribute('aria-label') || e.value || '').trim().slice(0, 12) + '」';
      const seen = [...root.querySelectorAll('*')].filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden' && !e.closest('.help-pop, .rg-sr, svg') && !(e.closest('details') && !e.closest('details').open && !e.closest('summary')));
      const own = (e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim());
      for (const e of seen) {
        const r = e.getBoundingClientRect();
        if (r.width && (r.left < R.left - 4.5 || r.right > R.right + 4.5)) bad.add('はみ出し ' + show(e));
        if (own(e) && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline' && !e.matches('select, option')) bad.add('字が切れる ' + show(e));
        if (e.matches('button') && own(e)) { const t = document.createRange(); t.selectNodeContents(e); if (new Set([...t.getClientRects()].filter((x) => x.width > 1).map((x) => Math.round((x.top + x.bottom) / 2 / 8))).size > 1 && !e.querySelector('kbd')) bad.add('ボタンの文が折れる ' + show(e)); }
        if (e.matches('button') && !e.textContent.trim() && !(e.getAttribute('aria-label') && e.dataset.tip)) bad.add('絵だけのボタンに、名前か吹き出しが無い ' + show(e));
        if (e.matches('button:not(.help), select, summary, [tabindex="0"], input[type="range"], label.chk, label.switch')) { const min = e.matches('input[type="range"], label.chk') ? 15 : 24; if (r.width < 24 || r.height < min) bad.add('小さい ' + show(e) + ' ' + Math.round(r.width) + '×' + Math.round(r.height)); }
      }
      // 重なり: 字か操作のある物どうし（盤と映像の中・帯の中と外の組は除く）
      const parts = seen.filter((e) => (own(e) || e.matches('button, select, input, video, .lv-meter, .lv-pad')) && !e.matches('input[role="switch"]') && !e.closest('.lv-pad *, .lv-screen *') && !e.parentElement.closest('button, select, .lv-pad'));
      const rs = parts.map((e) => e.getBoundingClientRect()), dock = parts.map((e) => !!e.closest('.lv-dock'));
      for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) {
        if (dock[i] !== dock[j] || parts[i].contains(parts[j]) || parts[j].contains(parts[i])) continue; const a = rs[i], b = rs[j];
        if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) bad.add('重なり ' + show(parts[i]) + ' と ' + show(parts[j]));
      }
      if (document.documentElement.scrollWidth > document.documentElement.clientWidth) bad.add('ページが横に送れる');
      // 字の濃さ（押せない物・大きな字は除く）
      const k = document.createElement('canvas'); k.width = k.height = 1; const g = k.getContext('2d', { willReadFrequently: true });
      const lum = (c) => { const [r, h, b] = [...c].slice(0, 3).map((v) => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * h + .0722 * b; };
      let low = 99, lowAt = '';
      for (const e of seen) {
        if (!own(e) || e.closest(':disabled, .btn-primary, .seg') || e.matches('.lv-letter, option')) continue; // 主ボタンと切り替えの色は style.css の物（どの画面も同じ）
        const chain = []; for (let x = e; x; x = x.parentElement) chain.unshift(getComputedStyle(x).backgroundColor);
        g.clearRect(0, 0, 1, 1); for (const c of chain) { g.fillStyle = c; g.fillRect(0, 0, 1, 1); } const back = lum(g.getImageData(0, 0, 1, 1).data);
        g.fillStyle = getComputedStyle(e).color; g.fillRect(0, 0, 1, 1); const ink = lum(g.getImageData(0, 0, 1, 1).data);
        const c = (Math.max(back, ink) + .05) / (Math.min(back, ink) + .05); if (c < low) { low = c; lowAt = show(e); }
      }
      if (low < 4.5) bad.add('字が薄い ' + lowAt + ' ' + low.toFixed(2));
      return { bad: [...bad], w: Math.round(R.width), h: Math.round(R.height), low: +low.toFixed(2), n: seen.length };
    })()`);
    const scroll = (to) => ev(`(() => { const s = document.querySelector('.inspector-scroll'); const w = getComputedStyle(s).overflowY === 'visible' ? document.scrollingElement : s; const p = document.querySelector('.lv').getBoundingClientRect(); const ws = document.querySelector('.workspace'), top = w === s ? s.getBoundingClientRect().top : getComputedStyle(ws).position === 'sticky' ? ws.getBoundingClientRect().height : 0; w.scrollTop += ${to === 'top' ? 'p.top - top - 8' : 'p.bottom - (w === s ? top + s.clientHeight : innerHeight)'}; return true; })()`);
    for (const dark of [false, true]) for (const w of [375, 768, 1024, 1440, 1920]) {
      const tag = `L-${w}-${dark ? 'dark' : 'light'}`;
      await setSize(w, 900, dark); await sleep(250);
      await openPanel(); await shot(`${tag}-first`);
      const first = await look();
      await use('mic'); await use('camera'); await waitFor(`document.querySelector('.lv-state').textContent.includes('枚/秒')`, 8000, '顔を見ている');
      const mid = await look();
      await scroll('top'); await frames(3); await shot(`${tag}-all`);
      await ev(`document.querySelectorAll('.lv-fold').forEach((d) => { d.open = true; }); true`); await frames(3);
      const all = await look();
      await scroll('end'); await frames(3); await shot(`${tag}-end`);
      const stage = await ev(`(() => { const r = document.querySelector('#rig-stage .rg-canvas').getBoundingClientRect(); return Math.round(Math.max(0, Math.min(innerHeight, r.bottom) - Math.max(0, r.top))); })()`);
      await ev(`document.querySelectorAll('.lv-fold').forEach((d) => { d.open = false; }); true`); await scroll('top');
      await ev(`document.activeElement?.blur?.(); true`);
      await startRec(); await aim(0.6, 0.3); await sleep(500); const rec = await look(); await shot(`${tag}-rec`);
      await key('r'); await made(); const done = await look(); await shot(`${tag}-made`);
      const bad = [...first.bad, ...mid.bad, ...all.bad, ...rec.bad, ...done.bad];
      check(`${w}px ${dark ? 'ダーク' : 'ライト'}: 重なり・はみ出し・切れた字・小さい押し所なし・字 4.5:1 以上・演じている間もステージが見える`, bad.length === 0 && stage > 150, `欄 ${first.w}px・高さ ${first.h}→${mid.h}→${all.h}・いちばん薄い字 ${Math.min(first.low, mid.low, all.low, rec.low, done.low)}・見えているステージ ${stage}px${bad.length ? ' ' + [...new Set(bad)].join(' / ') : ''}`);
      await ev(`document.querySelector('.lv-x')?.click(); (() => { const s = ${D}.store; for (const m of [...s.motions]) s.removeMotion(m.id, ''); s.setView({ playing: false, animId: ${D}.animations().find((a) => a.name === '歩き').id }); })(); true`);
    }
    await setSize(1280, 900);
  });

  await step('M', 'コンソールのエラー 0', async () => {
    // わざと止めた相手（誰もいない AI サーバ・偽の失敗）の知らせは数えない。本番の AI サーバ（5181）へ送ろうとした物は、止めてあっても必ず数える
    const errs = consoleErrors.filter((e) => /:5181\b/.test(e) || !/ERR_CONNECTION_REFUSED|127\.0\.0\.1:5184|Failed to load resource/.test(e));
    check(`エラー ${errs.length} 件`, errs.length === 0, errs.slice(0, 4).join(' / '));
    const odd = [...new Set(face.other)].filter((p) => p.startsWith('/api/face'));
    check('顔の口は、決めた 3 つだけを呼ぶ', odd.length === 0, odd.join());
  });

  console.log('\n==== 結果 ====');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.letter}] ${r.title}（${r.sec} 秒）`);
  console.log(failed ? `FAIL（${failed} 件）` : 'ALL PASS');
}

try { await main(); } catch (e) { console.error('e2e-pro-live 失敗:', e.message); failed++; }
await cleanup();
process.exit(failed ? 1 : 0);
