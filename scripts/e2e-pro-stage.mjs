// ステージの足した所の通し確認（Edge を CDP で動かす・Node 22 だけで動く）。仕様 docs/assetmaker/pro-ui-spec.md §2。
//
//   node scripts/e2e-pro-stage.mjs --url http://127.0.0.1:5195/ --out-dir tests/out/e2e/pro-stage [--steps A,B]
//
// 手順: A 演じる（基準の姿勢の上） / B 演じる（今の動きの上） / C 写し先（同じ窓・別の窓・主の窓が止まった時） / D 仕上がり / E 再生範囲
//       F 通り道 / G キー / H 音（音の時計・範囲・速さ・引いている間・消音・目盛り） / I 5 つの幅 × ライト／ダーク / J コンソールのエラー
// 音は window.__am.rig.debug.guide（動きに敷く音の置き場）から敷く。無ければ H と I が落ちる。
// 音は --mute-audio で出さない（音の時計は、いつもどおり進む）。AI サーバには繋がない。
// 絵の塗りは CPU に固定する（--disable-accelerated-2d-canvas）。GPU のままだと、画素を読む途中で塗り方が切り替わり、同じ絵でも数画素が 1 段だけ揺れるため、「画素が同じ」を見られない。
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LANDING } from './nav.mjs';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5199/', out: join(process.cwd(), 'tests', 'out', 'e2e', 'pro-stage'), steps: null };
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
/** AI サーバは誰もいない所へ向ける（本番 5181 を叩かない）。 */
const DEAD_AI = 'http://127.0.0.1:5184';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });

// ---- ブラウザ -------------------------------------------------------------------------------
const port = await freePort();
const profile = mkdtempSync(join(tmpdir(), 'e2e-edge-'));
const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-component-update', '--disable-background-networking', '--no-default-browser-check', '--disable-extensions', '--mute-audio', '--disable-accelerated-2d-canvas', '--window-size=1280,800', 'about:blank'], { stdio: 'ignore', windowsHide: true });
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
/** 音の出口（写した音の数・音量のつまみも）と、並べた音（始まる時計・音の中の位置・長さ・速さ・止めた時計）を控える。 */
const SPY = `window.__ac = []; { const AC = window.AudioContext; window.AudioContext = class extends AC { constructor(...a) { super(...a); this.__copies = 0; this.__gains = []; window.__ac.push(this); }
  createBuffer(...a) { this.__copies++; return super.createBuffer(...a); } createGain() { const g = super.createGain(); this.__gains.push(g); return g; } }; }
window.__nodes = []; { const P = AudioBufferSourceNode.prototype, st = P.start, sp = P.stop;
  P.start = function (w = 0, o = 0, d) { this.__n = { w, o, d: d ?? this.buffer.duration - o, r: this.playbackRate.value, stop: null }; window.__nodes.push(this.__n); return st.apply(this, arguments); };
  P.stop = function (t) { if (this.__n) this.__n.stop = t ?? this.context.currentTime; return sp.apply(this, arguments); }; }`;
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
    if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'assert')) consoleErrors.push('console: ' + m.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '));
    else if (m.method === 'Runtime.exceptionThrown') consoleErrors.push('exception: ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
    else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/beforeunload/.test(m.params.entry.text)) consoleErrors.push(`log: ${m.params.entry.text} ${m.params.entry.url ?? ''}`);
    for (const w of [...waiters]) if (w.method === m.method) { waiters.splice(waiters.indexOf(w), 1); w.res(m.params); }
  };
  for (const d of ['Page', 'Runtime', 'Log', 'DOM', 'Network']) await send(`${d}.enable`);
  await send('Browser.setDownloadBehavior', { behavior: 'deny' }); // 利用者のダウンロードの置き場に、物を出さない
  for (const source of [LANDING, `try { localStorage.setItem('assetmaker.aiUrl', ${JSON.stringify(DEAD_AI)}); } catch {}`, SPY]) await send('Page.addScriptToEvaluateOnNewDocument', { source });
}
async function setSize(w, h, dark = false) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
}
async function open() {
  await setSize(1280, 800);
  const l = once('Page.loadEventFired');
  await send('Page.navigate', { url: opt.url });
  await Promise.race([l, sleep(20000)]);
  await ev(`localStorage.clear(); ['work', 'rig', 'scene', 'rig.guide'].forEach((n) => indexedDB.deleteDatabase('assetmaker.' + n)); localStorage.setItem('assetmaker.aiUrl', ${JSON.stringify(DEAD_AI)}); 0`);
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
    await sleep(80);
  }
  throw new Error(`タイムアウト（${ms / 1000}s）: ${what}`);
}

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
  try { await reset(); await fn(); } catch (e) { check('手順が最後まで進む', false, e.message); try { await shot(`${letter}-error`); } catch { /* ignore */ } }
  results.push({ letter, title, ok: failed === before });
}

// ---- この通しの道具 --------------------------------------------------------------------------
const D = 'window.__am.rig.debug';
const CV = `document.querySelector('#rig-stage .rg-canvas')`;
const ID = 'user-e2e00001';
const NOAUTO = { breath: 0, blink: 0, sway: 0 };
const AUTO1 = { breath: 1, blink: 1, sway: 1 };
const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e;
const setView = (p) => ev(`${D}.store.setView(${JSON.stringify(p)}); true`);
const view = () => ev(`JSON.parse(JSON.stringify(${D}.store.view))`);
const time = () => ev(`${D}.stage.time()`);
const seek = async (t) => { await ev(`${D}.stage.seek(${t}); true`); await frames(3); };
const data = (k) => ev(`${CV}.dataset.${k}`);
const info = () => ev(`document.querySelector('#rig-stage .rg-info').textContent`);
const motion = () => ev(`JSON.stringify(${D}.store.motions)`);
const frames = (n = 3) => ev(`new Promise((r) => { let k = ${n}; const f = () => (k-- > 0 ? requestAnimationFrame(f) : r(true)); f(); })`);
const hash = (cv = CV) => ev(`(() => { const c = ${cv}; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let h = 2166136261; for (let i = 0; i < d.length; i++) h = Math.imul(h ^ d[i], 16777619); return h >>> 0; })()`);
/** コマごとの時刻（ms ミリ秒ぶん）。 */
const watch = (ms, expr = `${D}.stage.time()`) => ev(`new Promise((res) => { const out = []; const t0 = performance.now(); const f = () => { out.push(${expr}); if (performance.now() - t0 < ${ms}) requestAnimationFrame(f); else res(out); }; requestAnimationFrame(f); })`);
/** 動きの時刻が、実時間の何倍で進んでいるか。初めと終わりの 2 回だけ聞く（隠れた窓のタイマーは間引かれるので、画面の中では数えない）。輪をまたがない長い動きで使う。 */
async function pace(ms) {
  const at = () => ev(`[${D}.stage.time(), performance.now()]`);
  const [t0, w0] = await at();
  await sleep(ms);
  const [t1, w1] = await at();
  return (t1 - t0) / ((w1 - w0) / 1000);
}
/** 主の窓（main = false なら、写し先の別の窓 __w）を最小化する・戻す（document.hidden が本当に変わる）。Edge が裏で開くページもあるので、別の窓は「このページが開いた物」で見分ける。 */
async function minimize(on, main = true) {
  const { targetInfos } = await send('Target.getTargets');
  const { windowId } = await send('Browser.getWindowForTarget', { targetId: targetInfos.find((t) => t.type === 'page' && (main ? t.url.includes('e2e=1') : !!t.openerId)).targetId });
  await send('Browser.setWindowBounds', { windowId, bounds: { windowState: on ? 'minimized' : 'normal' } });
  await waitFor(`${main ? 'document' : 'window.__w.document'}.hidden === ${on}`, 5000, on ? '最小化' : '元の大きさ');
  await sleep(300);
}
/** 別の窓を開いて、写し先にする。 */
const openWindow = () => ev(`(() => { const w = window.open('', 'amlive', 'width=420,height=420'); if (!w) return false; window.__w = w; w.document.body.style.margin = '0'; const c = w.document.createElement('canvas'); c.style.cssText = 'display:block;width:100vw;height:100vh'; w.document.body.append(c); window.__wc = c; (window.__off ??= {}).w = ${D}.stage.mirrorTo(c, '#00b140'); return true; })()`, true);
const bone = (p) => ({ rot: 0, tx: 0, ty: 0, sx: 1, sy: 1, ...p });
const track = (b, prop, keys) => ({ bone: b, prop, keys: keys.map(([t, v]) => ({ t, v })) });
/** 自分の動き ID を、この中身に置き換える。 */
const setMotion = (o) => ev(`(() => { const s = ${D}.store; const m = { version: 1, id: '${ID}', name: '試し', family: 'humanoid', views: ['front'], duration: 1, loop: false, tracks: [], builtin: false, ...${JSON.stringify(o)} }; if (s.motions.some((x) => x.id === m.id)) s.previewMotion(m); else s.addMotion(m, ''); return true; })()`);
/** 偽の出どころ（決まった姿勢を返す）。呼ばれた dt を __calls に残す。over は __over で途中でも変えられる。 */
const live = (pose, over = null) => ev(`(() => { window.__calls = []; window.__over = ${JSON.stringify(over)}; ${D}.stage.setLive({ pose(dt) { window.__calls.push(dt); return ${JSON.stringify(pose)}; }, blink: () => false, over: () => window.__over ?? 'rest' }); return true; })()`);
const unlive = async () => { await ev(`${D}.stage.setLive(null); true`); await frames(3); };
const HEAD = (rot) => ({ bones: { head: bone({ rot }) }, slots: {} });
/** 同じ窓の写し先を足す（画面の外。姿勢だけで絵が決まるので、画素の比べに使う）。 */
const mirror = (name, w, h, bg, css = 'left:-3000px;top:0') => ev(`(() => { const c = document.createElement('canvas'); c.id = '${name}'; c.style.cssText = 'position:fixed;z-index:99;${css};width:${w}px;height:${h}px'; document.body.append(c); (window.__off ??= {})['${name}'] = ${D}.stage.mirrorTo(c, ${JSON.stringify(bg)}); return true; })()`);
const unmirror = (name) => ev(`(() => { window.__off['${name}'](); return true; })()`);
const EL = (name) => `document.getElementById('${name}')`;
const mouse = (type, x, y, o = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !o.buttons ? 'none' : 'left', buttons: type === 'mouseReleased' ? 0 : type === 'mousePressed' ? 1 : 0, clickCount: 1, ...o });
async function clickAt(x, y) { await mouse('mouseMoved', x, y); await mouse('mousePressed', x, y); await mouse('mouseReleased', x, y); await frames(3); }
async function drag(x0, y0, x1, y1) {
  await mouse('mouseMoved', x0, y0);
  await mouse('mousePressed', x0, y0);
  for (let i = 1; i <= 6; i++) { await mouse('mouseMoved', x0 + ((x1 - x0) * i) / 6, y0 + ((y1 - y0) * i) / 6, { buttons: 1 }); await frames(2); }
  await mouse('mouseReleased', x1, y1);
  await frames(3);
}
const center = (sel) => ev(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, l: r.left }; })()`);
const clickOn = async (sel) => { const c = await center(sel); await clickAt(c.x, c.y); };
async function key(k, code, vk, shift = false) {
  for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: k, code, windowsVirtualKeyCode: vk, modifiers: shift ? 8 : 0 });
  await frames(3);
}
const K = { prev: () => key(',', 'Comma', 188), next: () => key('.', 'Period', 190), prevKey: () => key('<', 'Comma', 188, true), nextKey: () => key('>', 'Period', 190, true), f: () => key('f', 'KeyF', 70), t: () => key('t', 'KeyT', 84) };
const altKey = (code) => ev(`document.body.dispatchEvent(new KeyboardEvent('keydown', { code: '${code}', key: '${code.replace('Digit', '')}', altKey: true, bubbles: true })); true`);
const band = () => ev(`(() => { const q = (s) => document.querySelector('#rig-stage ' + s); const b = q('.rg-band button'); return { play: !b.disabled, on: b.getAttribute('aria-pressed') === 'true', range: !q('.rg-scrub').disabled, speed: !q('.rg-speed').disabled, tip: b.dataset.tip }; })()`);
/** 絵の座標 → 画面の座標。 */
const toClient = (p) => ev(`(() => { const c = ${CV}, r = c.getBoundingClientRect(), [z, ox, oy] = c.dataset.xf.split(',').map(Number); return { x: r.left + ${p[0]} * z + ox, y: r.top + ${p[1]} * z + oy }; })()`);
const jointsAt = async (t) => { await seek(t); return JSON.parse(await data('joints')); };
/** キャラクターの「なめらかな変形」を外す・戻す（サンプルは変形あり。無い方は、揺れを 1/60 秒ずつ積む別の計算）。1 手として積む（preview だと、途中の「元に戻す」で変形が戻ってしまう）。戻り値 = 外す前に変形があったか。 */
const plainBody = (on) => ev(`(() => { const s = ${D}.store; if (!${on}) { s.commit(window.__char, '変形を戻す'); return true; } window.__char = s.character; const c = { ...s.character }; const had = !!c.deform?.enabled; delete c.deform; s.commit(c, '変形を外す'); return had; })()`);
/** 今の時刻の正しい絵: 別の時刻へ動かしてから戻して、頭から描き直させた物。 */
const redrawn = async (cv) => { const t = await time(); await seek(t > 0.3 ? 0 : 0.5); await seek(t); return hash(cv); };

/** どの手順も、スタジオ・時刻 0・自動の動きなし・何も選んでいない、から始める。 */
async function reset() {
  if (await ev('document.hidden')) await minimize(false); // 前の手順が途中で抜けた時（隠れたままだと、コマを待つ所で止まる）
  await ev(`(() => { for (const f of Object.values(window.__off ?? {})) f(); window.__off = {}; document.querySelectorAll('canvas[id^="m-"]').forEach((c) => c.remove()); window.__w?.close(); window.__w = null; ${D}.stage.setLive(null); return true; })()`);
  await setMotion({ tracks: [track('armUpperL', 'rot', [[0, 0], [0.5, -60], [1, 0]])] });
  await setView({ step: 3, animId: ID, studio: true, playing: false, speed: 1, auto: NOAUTO, showBones: false, selectedSlot: null, selectedBone: null, bg: 'light', pins: ['footL', 'footR'], limitsOn: true, onion: false, range: null, finish: false, trail: false });
  await mouse('mouseMoved', 2, 2);
  await ev(`document.activeElement?.blur?.(); true`);
  await seek(0);
}

async function main() {
  await connect();
  await open();
  await altKey('Digit0');
  await waitFor(`document.getElementById('app').dataset.ws === 'rig' && !!window.__am?.rig?.debug`, 15000, '10 の読み込み');
  await ev(`${D}.actions.loadSample().then(() => true)`);
  await waitFor(`!!${D}.store.character`, 20000, 'サンプルが入る');
  await sleep(400);

  await step('A', '演じる: 出どころの姿勢を描く・外すと元へ戻る', async () => {
    check('はじめの目印: live・finish・trail・audio は 0', (await Promise.all(['live', 'finish', 'trail', 'audio'].map(data))).join() === '0,0,0,0');
    await setView({ selectedBone: 'handL' });
    await seek(0.5);
    const h0 = await hash();
    check('（比べる元）スタジオの印が出ている: 関節・取っ手・ピン', (await data('joints')) !== '' && (await data('handle')) !== '' && (await data('pins')) === 'footL,footR');
    await live(HEAD(30));
    await sleep(500);
    const h1 = await hash();
    check('つなぐと絵が変わる・目印 live = 1・左上の札は「演じています」', h1 !== h0 && (await data('live')) === '1' && (await info()) === '演じています', await info());
    check('関節・取っ手・ピンの印を出さない', (await data('joints')) === '' && (await data('handle')) === '' && (await data('pins')) === '' && (await ev(`${CV}.getAttribute('role')`)) === 'img');
    const calls = await ev(`window.__calls`);
    const span = calls.slice(1).reduce((a, b) => a + b, 0);
    check('毎コマ 1 回聞く・渡す秒の合計が実時間と同じ', calls.length >= 20 && calls.slice(1).every((d) => d > 0 && d < 0.2) && span > 0.4 && span < 0.75, `${calls.length} 回・合計 ${span.toFixed(3)} 秒`);
    const b = await band();
    check('基準の姿勢の上では、帯の再生・つまみ・速さは効かない（わけを出す）', !b.play && !b.range && !b.speed && b.tip === '演じている間は使えません', JSON.stringify(b));
    const thin = await ev(`(() => { const x = document.querySelector('#rig-stage .rg-band button'); return [getComputedStyle(x).opacity, getComputedStyle(x.querySelector('svg')).opacity].join(); })()`);
    check('使えないボタンは絵だけが薄い（わけの吹き出しが透けて、下の字と重ならない）', thin === '1,0.45', thin);
    await shot('A-live');
    await K.next(); await K.f(); await K.t();
    const v = await view();
    check('演じている間は、時刻と見た目のキーが効かない', near(await time(), 0.5) && !v.finish && !v.trail);
    await unlive();
    check('外すと、元の時刻・元の絵へ戻る（画素が同じ）', (await hash()) === h0 && near(await time(), 0.5) && (await data('live')) === '0' && !/演じ/.test(await info()), await info());

    // つかめない（引いても動きが変わらない）
    const m0 = await motion();
    const j = JSON.parse(await data('joints')).handL;
    const p = await toClient(j);
    await live(HEAD(30));
    await frames(3);
    await drag(p.x, p.y, p.x + 40, p.y - 30);
    check('演じている間は、関節をつかめない（引いても動きは変わらない）', (await motion()) === m0);
    await unlive();
    await ev(`document.querySelector('#rig-stage .rg-fit').click(); true`);

    // ② と、自動の動きのある普通の再生でも同じ
    await setView({ step: 2 });
    await frames(3);
    const s2 = await hash();
    await live(HEAD(30));
    await frames(4);
    const s2l = await hash();
    await unlive();
    check('② 骨を直す段でも、つなぐと演じる姿勢・外すと同じ絵', s2l !== s2 && (await hash()) === s2);
    await setView({ step: 3, studio: false, auto: AUTO1 });
    await frames(6); // スタジオを出ると絵の置き場の高さが変わる。収まりが決まり直すのを待つ
    await ev(`${D}.stage.renderAt(0.7); true`);
    const s3 = await hash();
    await live(HEAD(30));
    await sleep(400);
    const s3l = await hash();
    await unlive();
    check('普通の再生（息・まばたき・揺れつき）を止めた所でも、外すと同じ絵・同じ時刻', s3l !== s3 && (await hash()) === s3 && near(await time(), 0.7), `${await time()}`);

    await setMotion({ duration: 20, loop: true, tracks: [track('head', 'rot', [[0, -20], [20, 20]])] });
    await ev(`${D}.stage.renderAt(3); true`);
    await setView({ playing: true });
    await sleep(200);
    const went = [await time()];
    await live(HEAD(30));
    went.push(await time()); // つないだ直後（つなぐ前からの行き来は、混んだ PC で 0.1 秒を超えるので比べない）
    await sleep(700);
    went.push(await time());
    went.push(await ev(`(() => { ${D}.stage.setLive(null); return ${D}.stage.time(); })()`)); // 外した所（同じ行き来の中で読む）
    await sleep(300);
    went.push(await time());
    check('再生中につなぐと、下の時刻は止まって待つ・外すと、そこから再生が続く', went[0] > 3.1 && went[1] < 3.9 && Math.abs(went[2] - went[1]) < 0.03 && Math.abs(went[3] - went[2]) < 0.05 && went[4] - went[3] > 0.2 && (await view()).playing === true, went.map((t) => t.toFixed(2)).join(' → '));

    // 引いている途中でつながれたら、引く前へ戻す
    await reset();
    const m1 = await motion();
    const q = await toClient(JSON.parse(await data('joints')).handL);
    await mouse('mouseMoved', q.x, q.y);
    await mouse('mousePressed', q.x, q.y);
    await mouse('mouseMoved', q.x + 40, q.y - 40, { buttons: 1 });
    await frames(3);
    const mid = await motion();
    await live(HEAD(30));
    await frames(3);
    await mouse('mouseReleased', q.x + 40, q.y - 40);
    await unlive();
    check('関節を引いている途中でつながれたら、引く前の動きへ戻す', mid !== m1 && (await motion()) === m1);

    // 10 を離れたら止まる
    await live(HEAD(30));
    await sleep(200);
    await altKey('Digit1');
    await waitFor(`document.getElementById('app').dataset.ws !== 'rig'`, 5000, 'Alt+1');
    await sleep(150);
    const n0 = await ev(`window.__calls.length`);
    await sleep(500);
    const n1 = await ev(`window.__calls.length`);
    await altKey('Digit0');
    await waitFor(`document.getElementById('app').dataset.ws === 'rig'`, 5000, 'Alt+0');
    await sleep(300);
    check('隠れている間は聞かない・戻ると続ける', n1 === n0 && (await ev(`window.__calls.length`)) > n1, `${n0} → ${n1}`);
    await unlive();
  });

  await step('B', '演じる: 今の動きの上に足す（over: motion）', async () => {
    await mirror('m-pix', 400, 600, null);
    await setMotion({ tracks: [track('head', 'rot', [[0, 60], [1, 60]])] });
    await seek(0);
    const want = await hash(EL('m-pix'));
    await setMotion({ tracks: [track('head', 'rot', [[0, 20], [1, 20]])] });
    await seek(0.25);
    const only = await hash(EL('m-pix'));
    const h0 = await hash();
    await live(HEAD(40));
    await frames(4);
    const alone = await hash(EL('m-pix'));
    await live(HEAD(40), 'motion');
    await frames(6);
    const both = await hash(EL('m-pix'));
    check('動きの 20 度 ＋ 出どころの 40 度 = 60 度の動きと画素が同じ（どちらか片方とは違う）', both === want && only !== want && alone !== want, JSON.stringify({ want, both, only, alone }));
    const ts = await watch(2600);
    const turns = ts.filter((t, i) => i > 0 && t < ts[i - 1]).length;
    const still = Math.max(...(() => { let run = 0; return ts.map((t, i) => (run = i > 0 && t === ts[i - 1] ? run + 1 : 0)); })());
    check('止まっていた動きも回り始め、1 回きりでも終わりで止まらず頭へ戻る', turns >= 2 && turns <= 3 && still <= 3 && Math.min(...ts) >= 0 && Math.max(...ts) <= 1, `${turns} 回・同じ時刻が続いたコマ ${still}`);
    const b = await band();
    check('帯は「再生」だけ効く', b.play && b.on && !b.range && !b.speed, JSON.stringify(b));
    await clickOn('#rig-stage .rg-band button');
    const t0 = await time();
    await sleep(300);
    const t1 = await time();
    await clickOn('#rig-stage .rg-band button');
    await sleep(300);
    check('「再生」で下の動きを止める・また回す', t0 === t1 && (await time()) !== t1, `${t0} ${t1} ${await time()}`);
    await ev(`window.__over = 'rest'; true`);
    await frames(4);
    const r = await hash(EL('m-pix'));
    check('途中で over が rest に変わったら、出どころだけの絵になり、帯の再生も効かなくなる', r === alone && !(await band()).play);
    await shot('B-over');
    await unlive();
    check('外すと、止まっていた元の時刻・元の絵へ戻る', (await hash()) === h0 && near(await time(), 0.25) && (await view()).playing === false, `${await time()}`);
  });

  await step('C', '写し先', async () => {
    await setMotion({ loop: true, tracks: [track('armUpperL', 'rot', [[0, 0], [0.5, -80], [1, 0]]), track('head', 'rot', [[0, -20], [0.5, 25], [1, -20]])] });
    await mirror('m-a', 360, 640, '#ffffff');
    await mirror('m-t', 640, 360, null);
    await setView({ studio: false });
    await frames(6);
    await ev(`${D}.stage.renderAt(0.3); true`);
    await frames(4);
    const size = await ev(`[...document.querySelectorAll('canvas[id^="m-"]')].map((c) => c.width + 'x' + c.height).join()`);
    check('大きさは写し先の幅・高さ × 画面の倍率', size === '360x640,640x360', size);
    // 絵の座標の同じ点どうしで色を比べる（拡大率が違うので、画素そのままでは比べられない）
    const differ = (name) => ev(`(() => { const a = ${CV}, b = ${EL(name)}, c = ${D}.store.character; const [z, ox, oy] = a.dataset.xf.split(',').map(Number);
      const k = Math.min(b.width * .92 / c.width, b.height * .92 / c.height), bx = (b.width - c.width * k) / 2, by = (b.height - c.height * k) / 2;
      const A = a.getContext('2d').getImageData(0, 0, a.width, a.height).data, B = b.getContext('2d').getImageData(0, 0, b.width, b.height).data; let sum = 0, n = 0, ink = 0;
      for (let i = 1; i < 80; i++) for (let j = 1; j < 80; j++) { const x = c.width * i / 80, y = c.height * j / 80; const p = (Math.floor(y * z + oy) * a.width + Math.floor(x * z + ox)) * 4, q = (Math.floor(y * k + by) * b.width + Math.floor(x * k + bx)) * 4; const d = (Math.abs(A[p] - B[q]) + Math.abs(A[p + 1] - B[q + 1]) + Math.abs(A[p + 2] - B[q + 2])) / 3; sum += d; n++; if (B[q] + B[q + 1] + B[q + 2] < 740) ink++; }
      return { mean: +(sum / n).toFixed(2), ink: +(ink / n).toFixed(3) }; })()`);
    const d0 = await differ('m-a');
    check('同じ絵が、縦横の比はそのまま・余白 4% で写る', d0.mean < 4 && d0.ink > 0.05, JSON.stringify(d0));
    const corner = (name) => ev(`(() => { const c = ${EL(name)}; return [...c.getContext('2d').getImageData(2, 2, 1, 1).data].join(); })()`);
    check('背景: 色を渡せばその色・null は透明', (await corner('m-a')) === '255,255,255,255' && (await corner('m-t')) === '0,0,0,0', `${await corner('m-a')} / ${await corner('m-t')}`);
    const a0 = await hash(EL('m-a'));
    await live(HEAD(50));
    await frames(4);
    const d1 = await differ('m-a');
    check('姿勢が変わると、写し先も同じ絵に変わる（演じている間も）', (await hash(EL('m-a'))) !== a0 && d1.mean < 4, JSON.stringify(d1));
    await unmirror('m-a');
    const a1 = await hash(EL('m-a'));
    await unlive();
    await frames(3);
    const d2 = await differ('m-a');
    check('外した写し先には、もう描かない', (await hash(EL('m-a'))) === a1 && d2.mean > d1.mean * 1.5 && (await data('mirrors')) === '1', JSON.stringify(d2));

    // 別の窓。20 秒の動きで測る（輪をまたがない）
    await setMotion({ duration: 20, loop: true, tracks: [track('head', 'rot', Array.from({ length: 41 }, (_, i) => [i / 2, i % 2 ? 30 : -30]))] });
    await ev(`${D}.stage.renderAt(0); true`);
    const opened = await openWindow();
    await setView({ playing: true });
    await sleep(300);
    check('別の窓を開いて写し先にできる', opened === true && (await data('mirrors')) === '2', `${opened}・写し先 ${await data('mirrors')} 枚`);
    const wc = await ev(`({ w: window.__wc.width, h: window.__wc.height, cw: window.__wc.clientWidth, ch: window.__wc.clientHeight, dpr: window.__w.devicePixelRatio, px: [...window.__wc.getContext('2d').getImageData(1, 1, 1, 1).data].join() })`);
    check('別の窓の大きさに合い、背景の色で塗られる', wc.w === Math.round(wc.cw * wc.dpr) && wc.h === Math.round(wc.ch * wc.dpr) && wc.w > 100 && wc.px === '0,177,64,255', JSON.stringify(wc));
    const one = (p) => p > 0.93 && p < 1.07;
    const p1 = await pace(1500);
    check('両方の窓が動いている時、時刻は 1 倍で進む（2 重に進まない）', one(p1), p1.toFixed(3));
    await minimize(true);
    const n0 = await data('raf');
    const w0 = await hash('window.__wc');
    const p2 = await pace(1500);
    const w1 = await hash('window.__wc');
    const n1 = await data('raf');
    await live(HEAD(30));
    await sleep(500);
    const calls = await ev(`window.__calls.length`);
    await ev(`${D}.stage.setLive(null); true`);
    await minimize(false);
    check('主の窓を最小化しても（コマが来ない）、別の窓のコマで動き続ける（1 倍・絵も変わる）', n1 === n0 && one(p2) && w0 !== w1, `${p2.toFixed(3)}・主のコマ ${n0} → ${n1}`);
    check('最小化している間も、演じる姿勢を聞き続ける', calls > 10, `${calls} 回`);
    const p3 = await pace(1200);
    check('主の窓が戻っても 1 倍のまま', one(p3), p3.toFixed(3));
    await ev(`window.__raf = window.requestAnimationFrame; window.requestAnimationFrame = () => 0; true`);
    await sleep(200);
    const p4 = await pace(1000);
    await ev(`window.requestAnimationFrame = window.__raf; ${D}.store.setView({ speed: 1.001 }); ${D}.store.setView({ speed: 1 }); true`); // 事件でコマを起こす
    check('隠れていないのに主の窓のコマが来ない時も、同じ', one(p4), p4.toFixed(3));
    await ev(`window.__w.close(); true`);
    await sleep(400);
    const left = await data('mirrors');
    const p5 = await pace(1000);
    check('窓が閉じたら自分で外れ、主の窓はそのまま動く', left === '1' && one(p5), `残り ${left}（同じ窓の 1 枚）・${p5.toFixed(3)}`);
  });

  await step('D', '仕上がりの見た目（view.finish）', async () => {
    const legs = { loop: true, tracks: [track('legUpperL', 'rot', [[0, 0], [0.5, 50], [1, 0]]), track('legUpperR', 'rot', [[0, 0], [0.5, -50], [1, 0]]), track('head', 'rot', [[0, 0], [0.5, 30], [1, 0]])] };
    await setMotion(legs);
    await setView({ auto: AUTO1, selectedBone: 'head', finish: true });
    await mirror('m-pix', 400, 600, null);
    await seek(0.5);
    const lowest = () => ev(`(() => { const c = ${EL('m-pix')}, d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = d.length - 1; i > 0; i -= 4) if (d[i] > 200) return Math.floor(i / 4 / c.width); return -1; })()`);
    const loose = await lowest(); // 接地なし: 脚を開くと、足が床から浮く
    await setMotion({ ...legs, ground: 'lock' });
    await seek(0);
    const floor = await lowest();
    await seek(0.5);
    const locked = await lowest();
    check('接地が効いている（脚を開いても、足の裏が床の高さのまま）', Math.abs(locked - floor) <= 2 && floor - loose > 20, `床 ${floor}・接地あり ${locked}・なし ${loose}（写し先の画素）`);
    await setView({ finish: false });
    await frames(4);
    const pose = await hash(EL('m-pix'));
    const h0 = await hash();
    await setView({ finish: true });
    await frames(4);
    const fin = await hash(EL('m-pix'));
    check('目印 finish = 1・左上の札は「仕上がりの見た目」・印は出ない', (await data('finish')) === '1' && (await info()) === '仕上がりの見た目' && (await data('joints')) === '' && (await data('handle')) === '' && (await data('pins')) === '' && (await data('studio')) === '1', await info());
    await shot('D-finish');
    const m0 = await motion();
    const p = await toClient(await ev(`(() => { const j = ${D}.store.character.joints.handL; return [j.x, j.y]; })()`));
    await drag(p.x, p.y, p.x + 30, p.y - 30);
    check('関節をつかめない（引いても動きは変わらない）', (await motion()) === m0);
    await ev(`document.querySelector('#rig-stage .rg-fit').click(); true`);
    await setView({ finish: false });
    await frames(4);
    check('切ると、元のポーズ操作へ戻る（画素が同じ・印も戻る）', (await hash()) === h0 && (await hash(EL('m-pix'))) === pose && (await data('handle')) !== '' && (await data('finish')) === '0');
    const play = async (t) => { await setView({ studio: false, finish: false, playing: false }); await ev(`${D}.stage.renderAt(${t}); true`); await frames(4); return hash(EL('m-pix')); };
    const normal = await play(0.5);
    check('普通の再生の 0.5 秒と、画素が同じ（ポーズ操作の絵とは違う）', fin === normal && fin !== pose, JSON.stringify({ fin, normal, pose }));
    // なめらかな変形の無いキャラクター（揺れを 1/60 秒ずつ積む方）でも同じ。サンプルは変形あり
    const deform = await plainBody(true);
    const plain = [];
    for (const t of [0.25, 0.75]) { // スタジオの時刻は 1/24 秒の格子に吸着するので、格子に乗る時刻で比べる
      const n = await play(t);
      await setView({ studio: true, finish: true });
      await seek(t);
      plain.push([await hash(EL('m-pix')), n]);
    }
    await plainBody(false);
    check('なめらかな変形の無いキャラクターでも、普通の再生と画素が同じ', deform && plain.every(([a, b]) => a === b) && plain[0][0] !== plain[1][0], JSON.stringify({ deform, plain }));
    // 仕上がりのまま、ほかの物を変える。どの後も、今の設定・今の時刻の絵（前の絵の控えが残らない）
    const act = (code) => ev(`(() => { const s = ${D}.store; ${code}; return true; })()`);
    const edit = `const m = s.motions.find((x) => x.id === '${ID}'); s.commitMotion({ ...m, tracks: m.tracks.map((t) => t.bone === 'head' ? { ...t, keys: t.keys.map((k, i) => i === 1 ? { ...k, v: -40 } : k) } : t) }, '直す')`;
    /** 動きも 1 手として積む（積んでいない動きは、ほかの物を積んだ時・元に戻した時に消える）。 */
    const setSteady = async (m) => { await setMotion(m); await act(`s.commitMotion(s.motions.find((x) => x.id === '${ID}'), '用意')`); };
    for (const smooth of [true, false]) {
      if (!smooth) await plainBody(true);
      await setSteady(legs);
      await setView({ studio: true, finish: true, playing: false, auto: AUTO1, selectedBone: null });
      await seek(0.5);
      const stale = []; const seen = new Set([await hash(EL('m-pix'))]);
      for (const [name, code] of [['キーを直す', edit], ['元に戻す', 's.undo()'], ['やり直す', 's.redo()'], ['自動の動きを切る', `s.setView({ auto: ${JSON.stringify(NOAUTO)} })`], ['骨を選ぶ', `s.setView({ selectedBone: 'handL', trail: true })`],
        ['関節の位置を変える', 'const c = s.character; s.preview({ ...c, joints: { ...c.joints, head: { x: c.joints.head.x + 30, y: c.joints.head.y } } })'], ['仕上がりを切って入れる', 's.setView({ finish: false }); s.setView({ finish: true })']]) {
        await act(code);
        await frames(4);
        const now = await hash(EL('m-pix'));
        seen.add(now);
        if (now !== await redrawn(EL('m-pix'))) stale.push(name);
      }
      // 演じている間に変えて、外す（外すと仕上がりへ戻る）
      await setView({ auto: AUTO1, trail: false });
      await frames(4);
      const old = await hash(EL('m-pix'));
      await live(HEAD(30));
      await frames(4);
      await setView({ auto: NOAUTO });
      await frames(4);
      await unlive();
      const back = await hash(EL('m-pix'));
      if (back !== await redrawn(EL('m-pix')) || back === old) stale.push('演じている間に自動の動きを切る');
      if ((await ev(`!!${D}.store.character.deform?.enabled`)) !== smooth) stale.push('（変形の有無が、途中で変わった）');
      if (!smooth) await plainBody(false);
      check(`仕上がりのまま、または演じている間に何を変えても、いつも今の設定の絵（変形${smooth ? 'あり' : 'なし'}）`, stale.length === 0 && seen.size === 4, `${stale.length ? `古い絵: ${stale.join('・')}・` : ''}${seen.size} 通りの絵（はじめ・キーを直した・自動の動きを切った・関節を動かした）`);
    }
    // 範囲の外から再生: 飛び込んだ 1 コマ目から、範囲の頭の絵（変形の無い方は揺れを積むので、前の姿勢を引きずると髪が跳ねる）
    await plainBody(true);
    await setMotion({ duration: 4, loop: true, tracks: [track('head', 'rot', [[0, 0], [1, 0], [2, 60], [3, -60], [4, 0]])] });
    await setView({ studio: true, finish: true, playing: false, auto: { ...NOAUTO, sway: 1 }, range: [2, 3] });
    await seek(2);
    const enter = await hash(EL('m-pix'));
    const jumped = [];
    for (const from of [0, 3.5]) {
      await seek(from);
      const first = await ev(`new Promise((res) => { const s = ${D}.store, c = ${EL('m-pix')}; const H = () => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let h = 2166136261; for (let i = 0; i < d.length; i++) h = Math.imul(h ^ d[i], 16777619); return h >>> 0; }; let n = 0; s.setView({ playing: true }); const f = () => { if (${D}.stage.time() === 2) { const h = H(); s.setView({ playing: false }); res(h); } else if (++n > 20) { s.setView({ playing: false }); res(null); } else requestAnimationFrame(f); }; requestAnimationFrame(f); })`);
      jumped.push(first);
    }
    await plainBody(false);
    check('仕上がりで、範囲の外（前・後ろ）から再生しても、揺れが跳ねない（1 コマ目が、範囲の頭を止めて見た絵と同じ）', jumped.every((h) => h === enter), JSON.stringify({ enter, jumped }));
    await setMotion({ ...legs, ground: 'lock' });
    await setView({ range: null, auto: AUTO1 });
    await setView({ studio: true, finish: true, playing: false });
    await seek(0);
    await setView({ playing: true });
    const ts = await watch(1500);
    check('仕上がりのまま再生できる', ts.filter((t, i) => i > 0 && t < ts[i - 1]).length >= 1 && (await data('finish')) === '1', `${ts.length} コマ`);
  });

  await step('E', '再生範囲（view.range）', async () => {
    const run = async (ms) => { await setView({ playing: true }); const ts = await watch(ms); await setView({ playing: false }); return ts; };
    const back = (ts) => ts.filter((t, i) => i > 0 && t < ts[i - 1]).length;
    await setView({ range: [0.25, 0.75] });
    await seek(0);
    const a = (await run(2600)).filter((t, i) => i > 0 || t > 0);
    check('範囲の外から再生すると始めへ・[始め, 終わり) を繰り返す・1 回きりの動きでも止まらない', a.slice(1).every((t) => t >= 0.25 && t < 0.75) && back(a.slice(1)) >= 4 && back(a.slice(1)) <= 6, `${Math.min(...a.slice(1)).toFixed(3)}〜${Math.max(...a.slice(1)).toFixed(3)}・${back(a.slice(1))} 回`);
    await seek(0.9);
    const b = await run(300);
    check('終わりより後ろから再生しても始めへ', b.slice(1).every((t) => t >= 0.25 && t < 0.75), b.slice(0, 4).map((t) => t.toFixed(3)).join(' '));
    await seek(0.5);
    const c = await run(150);
    check('範囲の中からは、その時刻から進む', c[1] >= 0.5 && c[1] < 0.75, c.slice(0, 4).map((t) => t.toFixed(3)).join(' '));
    await setView({ range: [2, 3] });
    await seek(0.8);
    const d = await run(500);
    check('動きの長さの外の範囲は、無い物として扱う（1 回きりの動きは終わりで少し止まる）', d.filter((t) => t === 1).length > 10, `${d.filter((t) => t === 1).length} コマ`);
    await setView({ range: [0.25, 0.75], studio: false });
    await ev(`${D}.stage.renderAt(0); true`);
    const e = await run(1400);
    check('スタジオを出た普通の再生では、範囲を使わない', Math.max(...e) === 1 && e.some((t) => t > 0 && t < 0.2), `〜${Math.max(...e)}`);
  });

  await step('F', '通り道（view.trail）', async () => {
    await setView({ trail: true });
    await frames(3);
    check('骨を選んでいなければ出さない', (await data('trail')) === '0');
    await setView({ selectedBone: 'handL' });
    await frames(3);
    check('1 秒の動き = 1/24 秒ごとに 25 点', (await data('trail')) === '25', await data('trail'));
    await shot('F-trail');
    const at = (await jointsAt(0.25)).handL;
    await seek(1);
    const p = await toClient(at);
    const m0 = await motion();
    await clickAt(p.x, p.y);
    const t = await time();
    check('点を押すと、その時刻へ移る', Math.min(Math.abs(t - 0.25), Math.abs(t - 0.75)) < 1.01 / 24, `${t}`);
    check('点を押しても、動きは変わらない・骨の選びもそのまま', m0 === (await motion()) && (await view()).selectedBone === 'handL');
    // 1 回目で時刻が移ると、関節が指の下に来る。続けて 2 回押しても、二度押しの操作（手・足 = ピン、ほか = 全体を見る）にしない
    const twice = [];
    for (const b of ['handL', 'armUpperL']) {
      await setMotion({ tracks: [track('armUpperL', 'rot', [[0, 0], [0.5, -60], [1, 0]]), track('chest', 'rot', [[0, 0], [1, 25]])] });
      await setView({ selectedBone: b });
      await ev(`document.querySelectorAll('#rig-stage .rg-zoom button')[2].click(); true`);
      const spot = (await jointsAt(0.25))[b];
      await seek(1);
      const q = await toClient(spot);
      const was = [await data('xf'), await data('pins')];
      await mouse('mouseMoved', q.x, q.y);
      for (const clickCount of [1, 2]) { await mouse('mousePressed', q.x, q.y, { clickCount }); await mouse('mouseReleased', q.x, q.y, { clickCount }); }
      await frames(4);
      twice.push({ b, t: await time(), xf: (await data('xf')) === was[0], pins: (await data('pins')) === was[1], sel: (await view()).selectedBone });
      await ev(`document.querySelector('#rig-stage .rg-fit').click(); true`);
    }
    check('点を続けて 2 回押しても、時刻が移るだけ（ピンも拡大も変わらない）', twice.every((x) => Math.abs(x.t - 0.25) < 1.01 / 24 && x.xf && x.pins && x.sel === x.b), JSON.stringify(twice));
    await setView({ selectedBone: 'handL' });
    await setMotion({ duration: 2, tracks: [track('armUpperL', 'rot', [[0, 0], [0.51, -60], [2, 0]])] });
    await frames(3);
    check('動きが変わったら引き直す（2 秒 = 49 点 ＋ 格子の外のキー 1 点）', (await data('trail')) === '50', await data('trail'));
    await setView({ finish: true });
    await frames(3);
    const f = await data('trail');
    await setView({ finish: false, studio: false });
    await frames(3);
    check('仕上がり・スタジオの外では出さない', f === '0' && (await data('trail')) === '0');
  });

  await step('G', 'キー（, . < > F T）', async () => {
    await setMotion({ tracks: [track('armUpperL', 'rot', [[0, 0], [0.5, -60], [1, 0]]), track('head', 'rot', [[0.25, 10], [0.75, -10]])] });
    await setView({ selectedBone: 'head' });
    await ev(`${CV}.focus(); true`);
    await K.next();
    const a = await time();
    await K.next(); await K.next(); await K.prev();
    const b = await time();
    check('. で 1 コマ次・, で 1 コマ前', near(a, 1 / 24) && near(b, 2 / 24), `${a} ${b}`);
    await K.nextKey();
    const c = await time();
    await K.nextKey();
    const d = await time();
    await K.nextKey();
    const e = await time();
    await K.prevKey();
    const f = await time();
    check('> < は、選んだ骨のキーへ（その先に無ければ動かない）', c === 0.25 && d === 0.75 && e === 0.75 && f === 0.25, [c, d, e, f].join());
    await setView({ selectedBone: null });
    await K.nextKey();
    check('骨を選んでいなければ、全部の骨のキーへ', (await time()) === 0.5, `${await time()}`);
    const v0 = await view();
    await K.f();
    const v1 = await view();
    await K.f();
    await K.t();
    const v2 = await view();
    await K.t();
    const v3 = await view();
    check('F = 仕上がりの入切・T = 通り道の入切（ほかの状態は変えない）', v1.finish && !v2.finish && v2.trail && JSON.stringify(v3) === JSON.stringify(v0) && JSON.stringify({ ...v1, finish: false }) === JSON.stringify(v0));
    await ev(`(() => { const x = document.createElement('input'); x.id = 'e2e-in'; document.body.append(x); x.focus(); return true; })()`);
    await K.f(); await K.t(); await K.next();
    check('入力中は効かない', JSON.stringify(await view()) === JSON.stringify(v0) && (await time()) === 0.5);
    await ev(`(() => { document.getElementById('e2e-in').remove(); const x = document.createElement('dialog'); x.id = 'e2e-dlg'; document.body.append(x); x.showModal(); return true; })()`);
    await K.f(); await K.t(); await K.next();
    check('ほかの窓が開いている時は効かない', JSON.stringify(await view()) === JSON.stringify(v0) && (await time()) === 0.5);
    await ev(`(() => { const x = document.getElementById('e2e-dlg'); x.close(); x.remove(); document.querySelector('#rig-stage .tl button').focus(); return true; })()`);
    await K.next();
    await K.f();
    check('フォーカスがタイムラインのボタンにあっても効く', near(await time(), 13 / 24) && (await view()).finish === true, `${await time()}`);
    await setView({ studio: false, finish: false });
    await ev(`${D}.stage.renderAt(0.5); document.activeElement?.blur?.(); true`);
    await K.next();
    await K.f();
    check('スタジオの外: 1 コマ送りは効く・F は何もしない', near(await time(), 13 / 24) && (await view()).finish === false, `${await time()}`);
  });

  await step('H', '音（音の時計に絵を合わせる）', async () => {
    if (!check('音の置き場（__am.rig.debug.guide）がある', await ev(`!!${D}.guide`))) return;
    const BTN = '#rig-stage .rg-soundbtn';
    const shown = () => ev(`(() => { const b = document.querySelector('${BTN}'); return !!b && b.getClientRects().length > 0; })()`);
    /** 1 秒の音（440 Hz）を敷く。offset = 動きの何秒目に音の頭を置くか。 */
    const song = (seconds, offset = 0) => ev(`(() => { const n = Math.round(48000 * ${seconds}); const c = new Float32Array(n); for (let i = 0; i < n; i++) c[i] = Math.sin(i * 2 * Math.PI * 440 / 48000) * 0.3; ${D}.guide.set('${ID}', { name: '試しの音', pcm: { channels: [c], length: n }, offset: ${offset}, volume: 0.8 }); return true; })()`);
    /** コマごとに、鳴っている音の所（音の時計 − 出力の遅れ）と、動きの時刻を比べる。 */
    const listen = (ms, offset = 0) => ev(`new Promise((res) => { const out = []; const ac = window.__ac.at(-1); const t0 = performance.now(); const f = () => { const at = ac.currentTime - Math.min(0.3, ac.outputLatency || ac.baseLatency || 0); const on = window.__nodes.filter((n) => n.w <= at && at < Math.min(n.w + n.d / n.r, n.stop ?? Infinity)); out.push({ t: ${D}.stage.time(), want: on.length ? on.at(-1).o + (at - on.at(-1).w) * on.at(-1).r + ${offset} : null, n: on.length }); if (performance.now() - t0 < ${ms}) requestAnimationFrame(f); else res(out); }; requestAnimationFrame(f); })`);
    const gap = (list, len) => { const g = list.filter((x) => x.want !== null).map((x) => { const d = Math.abs(x.t - x.want) % len; return Math.min(d, len - d); }); return { max: Math.max(...g), n: g.length, two: list.filter((x) => x.n > 1).length }; };
    const show = (g) => `ずれ 最大 ${(g.max * 1000).toFixed(1)} ms・${g.n} コマ・2 重 ${g.two}`;
    const start = async () => { await clickOn('#rig-stage .rg-band button'); await waitFor(`${CV}.dataset.audio === '1'`, 4000, '鳴り始める'); await sleep(150); };
    const stop = async () => { await setView({ playing: false }); await frames(3); };

    await setMotion({ loop: true, tracks: [track('head', 'rot', [[0, -20], [0.5, 20], [1, -20]])] });
    check('音の無い動きでは、帯に「音」を出さない', !(await shown()));
    await song(1);
    await frames(3);
    check('音を敷くと、帯に「音」が出る（名前つき・入）', (await shown()) && (await ev(`(() => { const b = document.querySelector('${BTN}'); return b.getAttribute('aria-label') + '/' + b.dataset.tip + '/' + b.getAttribute('aria-pressed'); })()`)) === '敷いた音を鳴らす/音を消す/true');
    await start();
    await shot('H-sound');
    const g1 = gap(await listen(3200), 1);
    check('繰り返しながら、動きの時刻が音に付いてくる（ずれ 1 コマ以内・2 重に鳴らない）', g1.max <= 1 / 24 && g1.n > 120 && g1.two === 0, show(g1));
    await setView({ range: [0.2, 0.6] });
    await sleep(200);
    const l2 = await listen(2000);
    const g2 = gap(l2, 0.4);
    check('範囲の繰り返しでも、音と絵が同じ所を回る', g2.max <= 1 / 24 && g2.two === 0 && l2.every((x) => x.t >= 0.2 && x.t < 0.6 + 1e-6), show(g2));
    await setView({ range: null, speed: 2 });
    await sleep(200);
    const g3 = gap(await listen(1500), 1);
    const rate = await ev(`window.__nodes.at(-1).r`);
    check('速さ 2 倍: 音も 2 倍で鳴り、付いてくる', rate === 2 && g3.max <= 1 / 24 && g3.two === 0, `${rate}・${show(g3)}`);
    await setView({ speed: 1 });
    await song(0.5, 0.25);
    await sleep(200);
    const l4 = await listen(2200, 0.25);
    const g4 = gap(l4, 1);
    check('ずらした短い音: 動きの 0.25〜0.75 秒だけ鳴る・鳴っていない間も時刻は進む', g4.max <= 1 / 24 && l4.some((x) => x.want === null && x.t < 0.2) && l4.some((x) => x.want === null && x.t > 0.8) && l4.filter((x) => x.want !== null).every((x) => x.t > 0.25 - 1 / 24 && x.t < 0.75 + 1 / 24), show(g4));

    const worst = [];
    for (const [name, seconds, offset, speed, range] of [['速さ 0.25', 1, 0, 0.25, null], ['速さ 0.5・音の途中から（ずらし -0.4）', 1, -0.4, 0.5, null], ['音が動きより長い・範囲 0.1〜0.3・速さ 2', 5, 0, 2, [0.1, 0.3]]]) {
      await setView({ speed, range });
      await song(seconds, offset);
      await sleep(350);
      const l = await listen(1100, offset);
      const g = gap(l, range ? range[1] - range[0] : 1);
      if (!(g.max <= 1 / 24 && g.n > 15 && g.two === 0)) worst.push(name);
      worst.max = Math.max(worst.max ?? 0, g.max);
    }
    check('遅い再生・負のずらし・動きより長い音・短い範囲でも、音に付いてくる', worst.length === 0, `ずれ 最大 ${(worst.max * 1000).toFixed(1)} ms ${worst.join(' ')}`);
    await setView({ speed: 1, range: null });
    await song(1);
    await ev(`new Promise((res) => { let n = 0; const s = ${D}.store; const f = () => { s.setView({ playing: n % 2 === 1 }); if (++n < 20) requestAnimationFrame(f); else res(true); }; f(); })`);
    await waitFor(`${CV}.dataset.audio === '1'`, 3000, '止めてすぐ再生の後に鳴る');
    await sleep(150);
    const g7 = gap(await listen(800), 1);
    check('止めてすぐ再生、を続けても、2 重に鳴らない・音に付いてくる', g7.two === 0 && g7.max <= 1 / 24 && g7.n > 30, show(g7));

    // 再生しながら引く（タイムラインの波形・大きさ・範囲の帯は、引いている間じゅう毎コマ変えてくる。置き場は、そのたびに音の入れ物を作り直す）
    await song(1);
    await sleep(300);
    const heard = () => ev(`(() => { const ac = window.__ac.at(-1); return { copies: ac.__copies, gain: +ac.__gains[0].gain.value.toFixed(3), cut: window.__nodes.filter((n) => n.stop !== null).length }; })()`);
    /** ms の間、毎コマ change（u = 0 → 1）を動かす。進んだ時刻 ÷ 実時間と、その前後の控え。 */
    const pull = async (ms, change) => {
      const a = await heard();
      const p = await ev(`new Promise((res) => { const s = ${D}.store, g = ${D}.guide; const set = (o) => g.set('${ID}', { ...g.get('${ID}'), ...o }); const t0 = performance.now(); let was = ${D}.stage.time(), sum = 0; const f = () => { const u = Math.min(1, (performance.now() - t0) / ${ms}); const t = ${D}.stage.time(); sum += t < was - 1e-9 ? t - was + 1 : t - was; was = t; if (u >= 1) return res(sum / ((performance.now() - t0) / 1000)); ${change}; requestAnimationFrame(f); }; requestAnimationFrame(f); })`);
      const b = await heard();
      return { pace: +p.toFixed(3), copies: b.copies - a.copies, cut: b.cut - a.cut, gain: b.gain };
    };
    const flows = (r) => r.pace > 0.9 && r.pace < 1.1 && r.copies === 0;
    const vol = await pull(800, 'set({ volume: 0.8 - 0.6 * u })');
    check('再生しながら大きさを引いても、絵が止まらない・鳴らし直さない・大きさは変わる', flows(vol) && vol.cut === 0 && vol.gain < 0.3 && vol.gain >= 0.2, JSON.stringify(vol));
    const slid = await pull(800, 'set({ offset: 0.3 * u })');
    await ev(`${D}.guide.set('${ID}', { ...${D}.guide.get('${ID}'), offset: 0.3 }); true`);
    await sleep(350);
    const g5 = gap(await listen(1300, 0.3), 1);
    check('再生しながら音をずらしても、絵が止まらない・手を止めると新しい位置で鳴る', flows(slid) && slid.cut === 0 && g5.max <= 1 / 24 && g5.n > 30 && g5.two === 0, `${JSON.stringify(slid)}・${show(g5)}`);
    await song(1);
    await setView({ range: [0, 0.98] });
    await seek(0);
    await setView({ playing: true });
    await waitFor(`${CV}.dataset.audio === '1'`, 3000, '範囲を引く前に鳴る');
    await sleep(150);
    const span = await pull(600, 's.setView({ range: [0, 0.98 - 0.02 * u] })');
    await setView({ range: [0, 0.5] });
    await sleep(400);
    const l6 = await listen(1300);
    const g6 = gap(l6, 0.5);
    check('再生しながら範囲を引いても、絵が止まらない・手を止めると新しい範囲を回る', flows(span) && g6.max <= 1 / 24 && g6.two === 0 && l6.every((x) => x.t < 0.5 + 1e-6), `${JSON.stringify(span)}・${show(g6)}`);
    await setView({ range: null });

    await song(1);
    await sleep(200);
    await clickOn(BTN);
    const quiet = [await data('audio'), new Set(await watch(300)).size, await ev(`localStorage.getItem('assetmaker.rig.sound')`), await ev(`document.querySelector('${BTN}').dataset.tip`)];
    check('「音」を切ると止まる・絵は動き続ける・覚える', quiet[0] === '0' && quiet[1] > 10 && quiet[2] === '0' && quiet[3] === '音を鳴らす', JSON.stringify(quiet));
    await clickOn(BTN);
    await waitFor(`${CV}.dataset.audio === '1'`, 3000, 'また鳴る');
    await stop();
    check('再生を止めると、音も止まる', (await data('audio')) === '0' && (await ev(`window.__nodes.every((n) => n.stop !== null || n.w + n.d / n.r <= window.__ac.at(-1).currentTime + 0.01)`)));

    await seek(0);
    const n0 = await ev(`window.__nodes.length`);
    const r = await center('.tl-ruler-track');
    await drag(r.l + 20, r.y, r.l + r.w - 20, r.y);
    const bits = await ev(`window.__nodes.slice(${n0}).map((n) => n.d)`);
    check('目盛りを引いている間、その 1 コマ（1/24 秒）ずつ鳴る', bits.length >= 3 && bits.every((d) => d <= 1 / 24 + 1e-6) && (await data('audio')) === '0', `${bits.length} 回・最長 ${Math.max(...bits).toFixed(4)} 秒`);

    await setMotion({ loop: false, tracks: [track('head', 'rot', [[0, -20], [1, 20]])] });
    await seek(0.7);
    await start();
    const l5 = await listen(1500);
    const held = l5.filter((x) => x.t === 1).length;
    check('1 回きりの動き: 終わりで少し止まり、頭からまた音と一緒に始まる', held > 15 && l5.some((x) => x.t < 0.4 && x.want !== null) && gap(l5.filter((x) => x.t < 1), 1).max <= 1 / 24, `止まったコマ ${held}`);
    await live(HEAD(20), 'motion');
    await sleep(200);
    const off = await ev(`(() => { const b = document.querySelector('${BTN}'); return { disabled: b.disabled, tip: b.dataset.tip }; })()`);
    check('演じている間は鳴らさない・「音」のボタンは、わけを出して押せなくなる', (await data('audio')) === '0' && off.disabled && off.tip === '演じている間は鳴りません', JSON.stringify(off));
    await unlive();
    await waitFor(`${CV}.dataset.audio === '1'`, 3000, '外すとまた鳴る');
    const silent = () => ev(`window.__nodes.every((n) => n.stop !== null || n.w + n.d / n.r <= window.__ac.at(-1).currentTime + 0.01)`);
    await setMotion({ duration: 20, loop: true, tracks: [track('head', 'rot', [[0, -20], [20, 20]])] });
    await song(20);
    await waitFor(`${CV}.dataset.audio === '1'`, 3000, '長い音');

    // 再生中に、今の動きが消えた（消した・足したのを元に戻した）
    await ev(`${D}.store.removeMotion('${ID}', '動きを消す'); true`);
    await frames(3);
    const gone = [await silent(), await data('audio'), await shown(), await ev(`document.querySelector('#rig-stage .rg-time').textContent`)];
    await ev(`${D}.store.undo(); true`);
    await frames(3);
    await waitFor(`${CV}.dataset.audio === '1'`, 3000, '元に戻すとまた鳴る');
    check('再生中に動きが消えたら、音も止まり、「音」のボタンも消える・元に戻すとまた鳴る', gone[0] && gone[1] === '0' && !gone[2] && (await shown()), gone.join('・'));

    // 使っていない音の出口は休む（無音でも、動いているだけで計算を使い続けるため）。次に鳴らす時は、起きるのを絵も待つ
    await stop();
    const awake = await ev(`window.__ac.at(-1).state`);
    await waitFor(`window.__ac.at(-1).state === 'suspended'`, 8000, '出口が休む');
    await setMotion({ loop: false, tracks: [track('head', 'rot', [[0, -20], [1, 20]])] });
    await seek(0.25);
    const woke = await ev(`new Promise((res) => { const s = ${D}.store, ac = window.__ac.at(-1), n0 = window.__nodes.length, t0 = performance.now(); let first = null, worst = 0, n = 0; s.setView({ playing: true }); const f = () => { const t = ${D}.stage.time(), at = ac.currentTime - Math.min(0.3, ac.outputLatency || ac.baseLatency || 0), on = window.__nodes.slice(n0).filter((x) => x.w <= at && x.stop === null).at(-1); if (first === null && t > 0.25) first = performance.now() - t0; if (on) { n++; worst = Math.max(worst, Math.abs(on.o + (at - on.w) - t)); } if (performance.now() - t0 < 650) requestAnimationFrame(f); else res({ skip: window.__nodes[n0]?.o, starts: window.__nodes.length - n0, wait: Math.round(first), worst: +(worst * 1000).toFixed(1), n, state: ac.state }); }; requestAnimationFrame(f); })`);
    check('止めて 3 秒で音の出口が休む・次の再生で、頭を飛ばさずに鳴り、絵が音に付いてくる', awake === 'running' && woke.state === 'running' && near(woke.skip, 0.25) && woke.starts === 1 && woke.worst <= 1000 / 24 && woke.n > 10 && woke.wait < 500, `${awake}・${JSON.stringify(woke)}`);

    await setMotion({ duration: 20, loop: true, tracks: [track('head', 'rot', [[0, -20], [20, 20]])] });
    await waitFor(`${CV}.dataset.audio === '1'`, 3000, '長い音');
    await minimize(true);
    const hid = [await silent(), await time()];
    await sleep(900);
    hid.push(await time());
    await minimize(false);
    const again = await time();
    await waitFor(`${CV}.dataset.audio === '1'`, 3000, '戻るとまた鳴る');
    check('窓が隠れたら、音も時刻も止まる・戻ると、その時刻から鳴り直す（飛ばない）', hid[0] && hid[1] === hid[2] && again - hid[1] >= 0 && again - hid[1] < 0.6, `${hid.join()} → ${again}`);

    // 主の窓が隠れている間は、写し先の別の窓が進める。その窓も無くなったら、進める物が無いので音も止める
    const ends = [];
    for (const [name, end] of [['別の窓も最小化', () => minimize(true, false)], ['写し先を外す', () => ev(`window.__off.w(); delete window.__off.w; true`)], ['別の窓を閉じる', () => ev(`window.__w.close(); true`)]]) {
      if (!(await openWindow())) { ends.push(`${name}: 窓が開かない`); continue; }
      await seek(1);
      await start();
      await minimize(true);
      await sleep(200);
      const on = [await silent(), await time()];
      await sleep(300);
      const moves = (await time()) > on[1];
      await end();
      await sleep(400);
      const off = [await silent(), await time(), await data('audio')];
      await sleep(300);
      const still = (await time()) === off[1];
      if (on[0] || !moves || !off[0] || !still || off[2] !== '0') ends.push(`${name}: ${JSON.stringify({ on, moves, off, still })}`);
      await ev(`window.__off.w?.(); delete window.__off.w; window.__w?.close(); true`);
      await minimize(false);
      await waitFor(`${CV}.dataset.audio === '1'`, 3000, `${name}の後、戻るとまた鳴る`);
      await stop();
    }
    check('主の窓が隠れた後、別の窓も隠れる・写し先を外す・別の窓を閉じる、のどれでも音が止まる', ends.length === 0, ends.join(' / '));
    await start();
    await altKey('Digit1');
    await waitFor(`document.getElementById('app').dataset.ws !== 'rig'`, 5000, 'Alt+1');
    await sleep(100);
    check('10 を離れると止まる', (await data('audio')) === '0' && (await silent()));
    await altKey('Digit0');
    await waitFor(`document.getElementById('app').dataset.ws === 'rig'`, 5000, 'Alt+0');
    await ev(`${D}.guide.set('${ID}', null); true`);
    await frames(3);
    check('音を外すと、「音」のボタンも消える', !(await shown()));
  });

  await step('I', '5 つの幅 × ライト／ダーク', async () => {
    await setMotion({ loop: true, tracks: [track('armUpperL', 'rot', [[0, 0], [0.5, -80], [1, 0]])] });
    // 帯に「音」がある時の幅で見る
    await ev(`(() => { const n = 48000; ${D}.guide.set('${ID}', { name: '音', pcm: { channels: [new Float32Array(n)], length: n }, offset: 0, volume: 1 }); return true; })()`);
    const look = () => ev(`(() => {
      const q = (s) => document.querySelector('#rig-stage ' + s); const band = q('.rg-band'), b = band.getBoundingClientRect();
      const kids = [...band.children].filter((e) => getComputedStyle(e).display !== 'none'); const rs = kids.map((e) => e.getBoundingClientRect());
      const bad = []; rs.forEach((r, i) => { if (r.left < b.left - .5 || r.right > b.right + .5 || r.top < b.top - .5 || r.bottom > b.bottom + .5) bad.push('はみ出し ' + kids[i].className); for (let j = i + 1; j < rs.length; j++) if (r.left < rs[j].right - .5 && rs[j].left < r.right - .5) bad.push('重なり ' + kids[i].className + ' ' + kids[j].className); });
      for (const e of band.querySelectorAll('[data-tip]')) { if (!e.getClientRects().length) continue; const r = e.getBoundingClientRect(), cs = getComputedStyle(e, '::after'), w = parseFloat(cs.width), l = cs.left === 'auto' ? r.right - w - parseFloat(cs.right) : r.left + parseFloat(cs.left), x = l + new DOMMatrix(cs.transform === 'none' ? undefined : cs.transform).m41; if (x < b.left - .5 || x + w > b.right + .5) bad.push('吹き出し ' + e.className); }
      const s = q('.rg-soundbtn'), sr = s?.getBoundingClientRect(); if (!sr || sr.width < 24 || sr.height < 24) bad.push('音のボタンが無い・小さい');
      const it = q('.rg-info'), i = it.getBoundingClientRect(), g = q('.rg-bgs').getBoundingClientRect(), v = q('.rg-view').getBoundingClientRect();
      if (it.scrollWidth > it.clientWidth + 1) bad.push('札の字が切れる'); if (i.right > g.left && i.bottom > g.top) bad.push('札と下地が重なる'); if (i.left < v.left || i.top < v.top) bad.push('札がはみ出す');
      if (document.documentElement.scrollWidth > document.documentElement.clientWidth) bad.push('横に送れる'); if (b.height !== 44) bad.push('帯の高さ ' + b.height);
      const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; };
      const rgb = (c) => { const k = document.createElement('canvas').getContext('2d'); for (const x of c) { k.fillStyle = x; k.fillRect(0, 0, 1, 1); } return [...k.getImageData(0, 0, 1, 1).data].slice(0, 3); };
      const base = getComputedStyle(document.getElementById('rig-stage')).backgroundColor, cs = getComputedStyle(it); const A = lum(rgb([base, cs.backgroundColor, cs.color])), B = lum(rgb([base, cs.backgroundColor])); const con = (Math.max(A, B) + .05) / (Math.min(A, B) + .05);
      return { bad, w: Math.round(b.width), con: +con.toFixed(2), tag: it.textContent, kids: kids.map((e) => e.className.split(' ').pop()).join(' ') };
    })()`);
    for (const dark of [false, true]) for (const w of [375, 768, 1024, 1440, 1920]) {
      await setSize(w, 900, dark);
      await setView({ selectedBone: 'handL', trail: true, finish: false, range: [0.25, 0.75] });
      await sleep(350);
      const a = await look();
      await shot(`I-${w}-${dark ? 'dark' : 'light'}-trail`);
      await setView({ finish: true });
      await frames(4);
      const b = await look();
      await live(HEAD(25), 'motion');
      await frames(6);
      const c = await look();
      await shot(`I-${w}-${dark ? 'dark' : 'light'}-live`);
      await unlive();
      const bad = [...a.bad, ...b.bad, ...c.bad];
      check(`${w}px ${dark ? 'ダーク' : 'ライト'}: 帯（音あり）・札に、重なり・はみ出し・切れなし・札の字 4.5:1 以上`, bad.length === 0 && b.tag === '仕上がりの見た目' && c.tag === '演じています' && Math.min(b.con, c.con) >= 4.5, `帯 ${a.w}px [${a.kids}]・${b.con}・${c.con}${bad.length ? ' ' + bad.join(' / ') : ''}`);
    }
    await ev(`${D}.guide.set('${ID}', null); true`);
    await setSize(1280, 800);
  });

  await step('J', 'コンソールのエラー 0', async () => {
    const errs = consoleErrors.filter((e) => !/ERR_CONNECTION_REFUSED|127\.0\.0\.1:5184|Failed to load resource/.test(e));
    check(`エラー ${errs.length} 件`, errs.length === 0, errs.slice(0, 3).join(' / '));
  });

  console.log('\n==== 結果 ====');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.letter}] ${r.title}`);
  console.log(failed ? `FAIL（${failed} 件）` : 'ALL PASS');
}

try { await main(); } catch (e) { console.error('e2e-pro-stage 失敗:', e.message); failed++; }
await cleanup();
process.exit(failed ? 1 : 0);
