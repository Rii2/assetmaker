// 配線の通し確認（Edge を CDP で動かす・Node 22 だけで動く）。仕様 docs/assetmaker/pro-ui-spec.md §1。
//
//   node scripts/e2e-pro-wire.mjs --url http://127.0.0.1:5195/ --out-dir tests/out/e2e-pro-wire [--steps A,B]
//
// 動きに敷く音の置き場を、本物の IndexedDB で確かめる（開き直し・続けて入れる・消す／元に戻す・読み込みの途中・ほかの窓・控え・使えない時・触った直後の読み直し）。
// 選んでいるキーが空になる所と、動画の選び（表情・衣装・口・目印）と再生範囲も、本物の画面で見る。
// 敷いた音が .amchar と .amproj に入って、何も無いブラウザで開くと戻る所も見る（pro-contract.md §13.1）。09 一括と MCP（tools/mcp）で書き直した .amchar と、ほかの窓で敷いた音も。
// 画面の部品は押さず、__am の debug から置き場を動かす（部品の通しは、それぞれの担当の物）。AI サーバには繋がない。
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { navTo } from './nav.mjs';

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const argv = process.argv.slice(2);
const opt = { url: 'http://127.0.0.1:5199/', out: join(process.cwd(), 'tests', 'out', 'e2e-pro-wire'), steps: null };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const next = () => argv[++i];
  if (a === '--url') opt.url = next();
  else if (a === '--out-dir') opt.out = next();
  else if (a === '--steps') opt.steps = next().split(',');
  else if (a === '--ai-off') { /* いつも繋がない */ } else if (a === '--help') { console.log('使い方: ファイル先頭のコメントを見てください'); process.exit(0); } else throw new Error(`知らない引数: ${a}`);
}
if (!/[?&]e2e=1/.test(opt.url)) opt.url += (opt.url.includes('?') ? '&' : '?') + 'e2e=1';
mkdirSync(opt.out, { recursive: true });
/** 誰もいない所へ向ける（本番 5181 を叩かない）。 */
const DEAD_AI = 'http://127.0.0.1:5184';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });

// ---- ブラウザ（窓を何枚も開く） ---------------------------------------------------------------
const port = await freePort();
const profile = mkdtempSync(join(tmpdir(), 'e2e-edge-'));
const edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-component-update', '--disable-background-networking', '--no-default-browser-check', '--disable-extensions', '--window-size=1280,800', 'about:blank'], { stdio: 'ignore', windowsHide: true });
const consoleErrors = [];
const results = [];
let failed = 0;
async function cleanup() {
  if (edge.pid) spawnSync('taskkill', ['/PID', String(edge.pid), '/T', '/F'], { stdio: 'ignore' });
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* ignore */ }
}
async function up() {
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.ok, () => false)) return;
    await sleep(150);
  }
  throw new Error('Edge の DevTools に繋がりません');
}
/** 窓（タブ）を 1 枚開く。inject = どのページよりも先に動かす物。 */
async function openPage(inject = '') {
  const t = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('WebSocket エラー')); });
  let id = 0;
  const pending = new Map();
  const waiters = [];
  const send = (method, params = {}) => new Promise((res, rej) => { const n = ++id; pending.set(n, { res, rej }); ws.send(JSON.stringify({ id: n, method, params })); });
  const once = (method) => new Promise((res) => waiters.push({ method, res }));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); return; }
    if (m.method === 'Page.javascriptDialogOpening') { send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); return; } // beforeunload（作りかけのまま移るとき）
    if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'assert')) consoleErrors.push('console: ' + m.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '));
    else if (m.method === 'Runtime.exceptionThrown') consoleErrors.push('exception: ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
    for (const w of [...waiters]) if (w.method === m.method) { waiters.splice(waiters.indexOf(w), 1); w.res(m.params); }
  };
  ws.onclose = () => { for (const p of pending.values()) p.rej(new Error('窓が閉じました')); pending.clear(); };
  for (const d of ['Page', 'Runtime', 'DOM', 'Network']) await send(`${d}.enable`);
  await send('Browser.setDownloadBehavior', { behavior: 'deny' }); // 利用者のダウンロードの置き場に、物を出さない
  await send('Network.setBlockedURLs', { urls: ['http://127.0.0.1:5181/*', 'http://localhost:5181/*'] }); // 本番の AI サーバへは、何があっても送らない
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('assetmaker.aiUrl', ${JSON.stringify(DEAD_AI)}); } catch {} ${inject}` });
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const waitFor = async (expr, ms = 20000, what = expr) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { try { if (await ev(expr)) return Date.now() - t0; } catch { /* 続ける */ } await sleep(60); }
    throw new Error(`タイムアウト（${ms / 1000}s）: ${what}`);
  };
  const loaded = async (f) => { const l = once('Page.loadEventFired'); await f(); await Promise.race([l, sleep(20000)]); };
  const go = (url = opt.url) => loaded(() => send('Page.navigate', { url }));
  const reload = () => loaded(() => send('Page.reload'));
  const shot = async (name) => { const r = await send('Page.captureScreenshot', { format: 'png' }); const f = join(opt.out, `${name}.png`); writeFileSync(f, Buffer.from(r.data, 'base64')); console.log(`      [shot] ${f}`); };
  /** 画面 name へ移って、その debug が出るまで待つ（window.D に置く）。 */
  const into = async (name, ready = true) => {
    await waitFor(`!!document.querySelector('#ws-tabs [data-ws="${name}"]')`);
    await ev(navTo(name));
    await waitFor(`!!window.__am?.${name}?.debug`, 30000, `${name} の読み込み`);
    await ev(`window.D = window.__am.${name}.debug, true`);
    if (ready && name === 'rig') await ev(`D.guide.ready.then(() => true)`);
  };
  /** 開き直して、10 に入る。 */
  const again = async () => { await reload(); await into('rig'); };
  const close = async () => { await fetch(`http://127.0.0.1:${port}/json/close/${t.id}`).catch(() => {}); ws.close(); await sleep(300); };
  return { send, ev, waitFor, go, reload, shot, into, again, close };
}

// ---- 検査の道具 -----------------------------------------------------------------------------
function check(name, ok, detail = '') {
  console.log(`    ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failed++;
  return ok;
}
async function step(letter, title, fn) {
  if (opt.steps && !opt.steps.includes(letter)) return;
  console.log(`[${letter}] ${title}`);
  const before = failed;
  try { await fn(); } catch (e) { check('手順が最後まで進む', false, e.message); }
  results.push({ letter, title, ok: failed === before });
}

// ---- この通しの道具 ------------------------------------------------------------------------
const js = JSON.stringify;
const same = (a, b) => js(a) === js(b);
/** 置き場（IndexedDB）の中身。DB がまだ無ければ作らない（空の物を作ると、画面の側が作れなくなる）。 */
const STORED = `(async () => {
  const d = await new Promise((r) => { const q = indexedDB.open('assetmaker.rig.guide'); q.onupgradeneeded = () => q.transaction.abort(); q.onsuccess = () => r(q.result); q.onerror = () => r(null); });
  if (!d) return [];
  const all = await new Promise((r, j) => { const q = d.transaction('guide').objectStore('guide').getAll(); q.onsuccess = () => r(q.result); q.onerror = () => j(q.error); });
  d.close();
  return all.map((x) => ({ id: x.id, name: x.name, rate: x.rate, type: x.channels[0].constructor.name, channels: x.channels.length, length: x.channels[0].length, offset: x.offset, volume: x.volume, text: x.text ?? null }));
})()`;
const stored = (p) => p.ev(STORED);
const ids = async (p) => (await stored(p)).map((x) => x.id);
/** 保存が落ち着いて、cond（置き場の中身 s の式）が成り立つまで待つ。 */
const until = (p, cond, ms = 10000) => p.waitFor(`(async () => { const s = await ${STORED}; return ${cond}; })()`, ms, `置き場: ${cond}`).then(() => true, () => false);
const list = (p) => p.ev(`JSON.parse(localStorage.getItem('assetmaker.rig.motions') ?? '[]').map((m) => m.id)`);
const addMotion = (p, id, tracks = []) => p.ev(`D.store.addMotion({ version: 1, id: ${js(id)}, name: ${js(id)}, family: 'humanoid', views: ['front'], duration: 1, loop: false, tracks: ${js(tracks)}, builtin: false }, '足す'), true`);
/** 音（決まった形の波・sec 秒）。式のまま返す。 */
const sound = (sec, o = {}) => `({ name: ${js(o.name ?? '声')}, pcm: { channels: Array.from({ length: ${o.channels ?? 1} }, (_, c) => Float32Array.from({ length: ${Math.round(sec * 48000)} }, (_, i) => Math.sin(i * 0.01 + c) * 0.5)), length: ${Math.round(sec * 48000)} }, offset: ${o.offset ?? 0}, volume: ${o.volume ?? 1}${o.text ? `, text: ${js(o.text)}` : ''} })`;
const put = (p, id, sec, o) => p.ev(`D.guide.set(${js(id)}, ${sound(sec, o)}), true`);
const has = (p, id) => p.ev(`!!D.guide.get(${js(id)})`);
const toast = (p) => p.ev(`(() => { const t = document.getElementById('toast'); return t.hidden ? '' : t.textContent; })()`);
const FAILED = '動きに敷いた音をブラウザに保存できませんでした';
/** 何も残っていない所から始める（ほかの窓は閉じてあること）。 */
async function fresh(p) {
  await p.go('about:blank');
  await p.go();
  // 消したら、AI サーバの行き先をすぐに入れ直す（次に開くまでの間に、この画面が初めの行き先 = 本番へ聞きに行かないように）
  await p.ev(`(async () => { localStorage.clear(); localStorage.setItem('assetmaker.aiUrl', ${js(DEAD_AI)}); for (const n of ['work', 'rig', 'scene', 'rig.guide']) await new Promise((r) => { const q = indexedDB.deleteDatabase('assetmaker.' + n); q.onsuccess = q.onerror = q.onblocked = r; }); return true; })()`);
  await p.again();
}

async function main() {
  await up();
  const p = await openPage();
  await fresh(p);

  await step('A', '音は Int16 で覚え、開き直しても同じ', async () => {
    for (const id of ['user-wire0001', 'user-wire0002']) await addMotion(p, id);
    await put(p, 'user-wire0001', 1.5, { name: 'こんにちは', offset: -0.25, volume: 0.8, text: 'こんにちは、元気？' });
    await put(p, 'user-wire0002', 2, { channels: 2 });
    check('入れたら、すぐ使える', await has(p, 'user-wire0001') && await has(p, 'user-wire0002'));
    await until(p, 's.length === 2');
    const s = await stored(p);
    check('置き場の形', same(s[0], { id: 'user-wire0001', name: 'こんにちは', rate: 48000, type: 'Int16Array', channels: 1, length: 72000, offset: -0.25, volume: 0.8, text: 'こんにちは、元気？' }) && s[1]?.channels === 2 && s[1]?.length === 96000, js(s));
    await p.again();
    const back = await p.ev(`(() => { const g = D.guide.get('user-wire0001'); const w = ${sound(1.5)}.pcm.channels[0]; let worst = 0; g.pcm.channels[0].forEach((v, i) => { worst = Math.max(worst, Math.abs(v - w[i])); }); return { name: g.name, text: g.text, offset: g.offset, volume: g.volume, n: g.pcm.length, worst }; })()`);
    check('開き直しても、名前・文・ずれ・音量・音が同じ（丸めの差 1/32768 以下）', back.name === 'こんにちは' && back.text === 'こんにちは、元気？' && back.offset === -0.25 && back.volume === 0.8 && back.n === 72000 && back.worst <= 1 / 32768, js(back));
  });

  await step('B', '引いている間、同じ動きへ続けて入れる', async () => {
    await put(p, 'user-wire0002', 20, { channels: 2 });
    await until(p, `s.some((x) => x.id === 'user-wire0002' && x.length === 960000)`);
    const r = await p.ev(`(async () => {
      let puts = 0; const real = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function (...a) { puts++; return real.apply(this, a); };
      const t0 = performance.now(); let n = 0;
      while (performance.now() - t0 < 2000) { D.guide.set('user-wire0002', { ...D.guide.get('user-wire0002'), offset: ++n / 1000 }); await new Promise((r) => requestAnimationFrame(r)); }
      const during = puts; await new Promise((r) => setTimeout(r, 1200)); IDBObjectStore.prototype.put = real;
      return { n, during, puts, last: n / 1000 };
    })()`);
    check('書くのは 0.3 秒に 1 回まで（20 秒・2 本 = 1 回 3.8 MB）', r.n > 10 && r.during >= 1 && r.puts <= 8, `2 秒に set ${r.n} 回・書いた回数 ${r.puts}`);
    await p.again();
    check('開き直すと、最後のずれが残っている', await p.ev(`Math.abs(D.guide.get('user-wire0002').offset - ${r.last}) < 1e-9`));
  });

  await step('C', '消す・元に戻す', async () => {
    await p.ev(`(D.guide.set('user-wire0002', null), D.guide.set('user-wire0002', ${sound(0.5, { name: '入れ直し' })}), true)`);
    check('消してすぐ入れると、入れた方が残る', await until(p, `s.some((x) => x.id === 'user-wire0002' && x.name === '入れ直し')`));
    await p.ev(`D.store.removeMotion('user-wire0001', '動きを消す'), true`);
    await sleep(300);
    const kept = await has(p, 'user-wire0001') && (await ids(p)).includes('user-wire0001');
    await p.ev(`D.store.undo(), true`);
    check('動きを消しただけでは音は残る・元に戻すと音つきで戻る', kept && await has(p, 'user-wire0001') && (await list(p)).includes('user-wire0001'));
    await p.ev(`D.store.removeMotion('user-wire0001', '動きを消す'), true`);
    await sleep(200);
    await p.again();
    check('消したまま開き直すと、その音だけを捨てる', await until(p, `s.length === 1 && s[0].id === 'user-wire0002'`) && !(await has(p, 'user-wire0001')) && await has(p, 'user-wire0002'), (await ids(p)).join());
  });

  await step('D', '読み込みが終わる前に触る', async () => {
    for (const id of ['user-wire0003', 'user-wire0004', 'user-wire0005', 'user-wire0006']) await addMotion(p, id);
    for (const id of ['user-wire0003', 'user-wire0004', 'user-wire0005']) await put(p, id, 1);
    await until(p, 's.length === 4');
    // 置き場を開くのを、下で放す（__quick）まで待たせた窓（決まった秒で遅らせると、混んでいる時は触る前に開いてしまう）
    const q = await openPage(`{ const real = IDBFactory.prototype.open; IDBFactory.prototype.open = function (name, v) {
      if (name !== 'assetmaker.rig.guide' || window.__quick) return real.call(this, name, v);
      const f = {}; (window.__held ??= []).push(() => { const r = real.call(this, name, v); for (const k of ['onupgradeneeded', 'onsuccess', 'onerror', 'onblocked']) r[k] = (e) => { f.result = r.result; f.error = r.error; f[k]?.(e); }; }); return f; }; }`);
    await q.go();
    await q.into('rig', false);
    const early = await q.ev(`(() => {
      const none = D.guide.get('user-wire0003') === null;
      D.guide.set('user-wire0003', ${sound(0.25, { name: '新しい' })});
      D.guide.set('user-wire0004', null);
      D.guide.copy('user-wire0005', 'user-wire0006');
      D.store.removeMotion('user-wire0005', '動きを消す');
      let done = false; void D.guide.ready.then(() => { done = true; }); return Promise.resolve().then(() => ({ none, done, set: D.guide.get('user-wire0003')?.name }));
    })()`);
    await q.ev(`(window.__quick = true, (window.__held ?? []).forEach((go) => go()), D.guide.ready.then(() => { D.store.undo(); return true; }))`);
    const after = await q.ev(`(['user-wire0003', 'user-wire0004', 'user-wire0005', 'user-wire0006', 'user-wire0002'].map((id) => D.guide.get(id)?.name ?? null))`);
    check('読み込みの前は空・入れた物はすぐ使える', early.none && !early.done && early.set === '新しい', js(early));
    check('読み終わっても、入れた物・消した物はそのまま。写した物・ほかの音も在る', after[0] === '新しい' && after[1] === null && after[3] === '声' && after[4] === '入れ直し', js(after));
    check('読み込みの間に消した動きを元に戻すと、音も在る', after[2] === '声' && (await q.ev(`D.store.motions.some((m) => m.id === 'user-wire0005')`)));
    check('置き場も同じ', await until(q, `s.length === 4 && !s.some((x) => x.id === 'user-wire0004') && s.find((x) => x.id === 'user-wire0003').length === 12000`), (await ids(q)).join());
    await q.close();
  });

  await step('E', 'ほかの窓と同時', async () => {
    await fresh(p);
    const older = await openPage(); // 動きを足す前の一覧を持つ窓
    await older.go();
    await older.into('rig');
    await addMotion(p, 'user-wireaaaa');
    await put(p, 'user-wireaaaa', 1);
    await until(p, 's.length === 1');
    await addMotion(older, 'user-wirebbbb'); // 一覧は、両方の窓で足した分が残る（契約 §13.5）
    await put(older, 'user-wirebbbb', 1);
    await put(older, 'user-wirecccc', 1); // 一覧には無い動きの音
    await until(p, 's.length === 3');
    const written = await list(p);
    const third = await openPage();
    await third.go();
    await third.into('rig');
    await sleep(500);
    check('一覧に無くても、ほかの窓が開いている間は捨てない', same(written, ['user-wireaaaa', 'user-wirebbbb']) && (await ids(p)).length === 3, `一覧 ${written.join()}・音 ${(await ids(p)).join()}`);
    await p.ev(`D.store.commitMotion({ ...D.store.motions.find((m) => m.id === 'user-wireaaaa'), name: '直した' }, '名前を変える'), true`);
    await third.close();
    await older.close();
    await p.again();
    check('その動きを直して開き直しても、音がある', await has(p, 'user-wireaaaa') && (await list(p)).includes('user-wireaaaa'));
    // 同じ動きへ、2 つの窓から同時に
    const other = await openPage();
    await other.go();
    await other.into('rig');
    const loop = (base) => `(async () => { const c = new MessageChannel(); for (let i = 1; i <= 40; i++) { D.guide.set('user-wireaaaa', { ...D.guide.get('user-wireaaaa'), offset: ${base} + i / 100 }); await new Promise((r) => { c.port1.onmessage = r; c.port2.postMessage(0); }); } return true; })()`;
    await Promise.all([p.ev(loop(0)), other.ev(loop(1))]);
    await sleep(1200);
    await until(p, `[0.4, 1.4].some((v) => Math.abs(s.find((x) => x.id === 'user-wireaaaa').offset - v) < 1e-9)`); // 裏の窓のタイマーは 1 秒に 1 回まで。PC が混んでいると、1.2 秒では最後の値まで書き終わらない
    const one = (await stored(p)).find((x) => x.id === 'user-wireaaaa');
    check('同じ動きへ同時に入れても壊れない（どちらかの最後の値）', one.length === 48000 && [0.4, 1.4].some((v) => Math.abs(one.offset - v) < 1e-9), js(one));
    await other.close();
    await p.waitFor(`navigator.locks.query().then((q) => q.held.filter((l) => l.name === 'assetmaker.rig.guide').length === 1)`, 60000, '閉じた窓の印が外れる'); // PC が混んでいると、ブラウザが窓を片付け終わるまで何秒も掛かる（空のページでも 1〜20 秒）
    await p.again();
    check('窓が 1 つになったら、一覧に無い動きの音は捨てる', await until(p, `s.length === 2 && ['user-wireaaaa', 'user-wirebbbb'].every((v) => s.some((x) => x.id === v))`), (await ids(p)).join());
  });

  await step('F', '保存できない時', async () => {
    // 上限は、まだ 1 回も書いていない置き場で試す（ブラウザは空きの見積もりを 30 秒ほど使い回すので、書いた後に上限を変えても効かない）
    const other = new URL(opt.url);
    other.hostname = other.hostname === 'localhost' ? '127.0.0.1' : 'localhost';
    const f = await openPage();
    await f.send('Storage.overrideQuotaForOrigin', { origin: other.origin, quotaSize: 1000 });
    await f.go(other.href);
    await f.into('rig');
    await put(f, 'user-wireffff', 5);
    await f.waitFor(`!document.getElementById('toast').hidden`, 10000, '知らせ').catch(() => {});
    const text = await toast(f);
    check('一杯の時: 画面では使える・何をすればよいかを知らせる', (await f.ev(`D.guide.get('user-wireffff').pcm.length`)) === 240000 && (await stored(f)).length === 0 && text.startsWith(FAILED) && text.includes('WAV で保存'), text);
    await f.shot('F-full');
    await f.send('Storage.overrideQuotaForOrigin', { origin: other.origin });
    await f.ev(`(D.guide.set('user-wireffff', { ...D.guide.get('user-wireffff'), volume: 0.5 }), true)`);
    check('空いてから触ると、保存される', await until(f, `s.find((x) => x.id === 'user-wireffff')?.volume === 0.5`));
    await f.close();
    for (const [name, code, ready] of [
      ['無い', `Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true });`, true],
      ['開けない', `IDBFactory.prototype.open = function () { throw new DOMException('denied', 'SecurityError'); };`, true],
      ['返事をしない', `IDBFactory.prototype.open = function () { return {}; };`, false],
    ]) {
      const q = await openPage(code);
      await q.go();
      await q.into('rig', ready);
      const r = await q.ev(`(async () => { D.guide.set('user-wirexxxx', ${sound(0.1)}); D.guide.copy('user-wirexxxx', 'user-wireyyyy'); await new Promise((r) => setTimeout(r, 300)); return [D.guide.get('user-wirexxxx')?.pcm.length, D.guide.get('user-wireyyyy')?.pcm.length]; })()`);
      const told = await toast(q);
      check(`IndexedDB が${name}時も、入れた音と写した音を使える${ready ? '・知らせる' : ''}`, same(r, [4800, 4800]) && (!ready || told.startsWith(FAILED)), `${js(r)} ${told}`);
      await q.close();
    }
  });

  await step('G', '前回の控えの続きを開くと、音も戻る', async () => {
    await fresh(p);
    // 動きの一覧を書けない（一杯）まま閉じた: 一覧には無く、控えにだけ在る動き
    await p.ev(`(() => { let n = 2 ** 22; let i = 0; while (n > 0) { try { localStorage.setItem('junk' + i++, 'x'.repeat(n)); } catch { n = Math.floor(n / 2); } } return true; })()`);
    await p.ev(`D.actions.loadSample().then(() => true)`);
    await p.waitFor(`!!D.store.character`, 20000, 'サンプルが入る');
    await addMotion(p, 'user-wiredddd');
    await put(p, 'user-wiredddd', 1);
    const failedSave = await p.ev(`D.store.motionsSaveFailed`);
    await p.waitFor(`navigator.locks.query().then((q) => q.held.some((l) => /^assetmaker\\.rig\\/[abc]$/.test(l.name)))`, 20000, '控えを書く');
    await sleep(1500);
    await p.again();
    await sleep(500);
    check('一覧に無くても、控えが残っている間は捨てない', failedSave && !(await list(p)).includes('user-wiredddd') && (await ids(p)).includes('user-wiredddd'));
    await p.ev(`[...document.querySelectorAll('#rig-panel .pj-draft button')].find((x) => x.textContent.trim() === '開く').click(), true`);
    await p.waitFor(`D.store.motions.some((m) => m.id === 'user-wiredddd')`, 20000, '続きが開く');
    check('続きを開くと、動きと一緒に音も在る', await has(p, 'user-wiredddd'));
  });

  await step('H', '選んでいるキーが空になる所', async () => {
    await fresh(p);
    await p.ev(`D.actions.loadSample().then(() => true)`);
    await p.waitFor(`!!D.store.character`, 20000, 'サンプルが入る');
    // 選ぶキーは、本当に在る物（無いキーの選びは、動きを直した時にタイムラインが外す）
    for (const id of ['user-wire0007', 'user-wire0008']) await addMotion(p, id, [{ bone: 'head', prop: 'rot', keys: [{ t: 0, v: 0 }, { t: 0.5, v: 10 }] }]);
    await p.ev(`D.store.setView({ step: 3, animId: 'user-wire0007', studio: true }), true`);
    const r = await p.ev(`(() => {
      const k = D.keys; const st = D.store; const ref = (t) => ({ kind: 'bone', bone: 'head', prop: 'rot', t }); const out = {}; let n = 0; k.subscribe(() => { n++; });
      const at = (name) => { out[name] = [k.refs.length, n]; };
      k.set([ref(0), ref(0.5)]); at('選ぶ'); k.set([ref(0), ref(0.5)]); at('同じ物をもう一度');
      st.setView({ speed: 0.5 }); st.setView({ range: [0, 0.5] }); st.commitMotion({ ...st.motions.find((m) => m.id === 'user-wire0007'), loop: true }, '繰り返す'); at('速さ・範囲・動きを直す');
      let seen = -1; const off = st.subscribe(() => { if (seen < 0) seen = k.refs.length; });
      st.setView({ animId: 'user-wire0008' }); off(); at('動きを替える'); out.seen = seen;
      k.set([ref(0)]); st.setView({ studio: false }); at('スタジオを出る');
      return out;
    })()`);
    check('同じ物を選び直しても知らせない・速さや範囲や直しでは残る', same(r['選ぶ'], [2, 1]) && same(r['同じ物をもう一度'], [2, 1]) && same(r['速さ・範囲・動きを直す'], [2, 1]), js(r));
    check('動きを替えると空・知らせは 1 回・段が描き直す時には、もう空', same(r['動きを替える'], [0, 2]) && r.seen === 0, js(r));
    check('スタジオを出ると空', same(r['スタジオを出る'], [0, 4]), js(r['スタジオを出る']));
  });

  await step('I', '動画の選びと再生範囲（11 の画面が動いたまま）', async () => {
    await p.into('scene');
    const r = await p.ev(`(async () => {
      const st = D.store; const p0 = await D.sampleProject(st.project); st.load(p0);
      const cut = st.project.cuts.find((c) => c.items.some((i) => i.kind === 'actor') && c.lines.length > 0); const actor = cut.items.find((i) => i.kind === 'actor'); const line = cut.lines[0];
      const patch = (p, f) => ({ ...p, cuts: p.cuts.map((c) => (c.id === cut.id ? f(c) : c)) });
      st.commit({ ...patch(st.project, (c) => ({ ...c,
        items: c.items.map((i) => (i.id === actor.id ? { ...i, faces: [{ id: 'f1', name: '笑顔', start: 0, duration: null, face: {}, fade: 0 }], skinKeys: [{ t: 0.5, skinId: null }] } : i)),
        lines: c.lines.map((l) => (l.id === line.id ? { ...l, mouth: [{ t: 0, tag: 'open' }, { t: 0.2, tag: 'closed' }] } : l)) })), markers: [{ id: 'mk1', t: 1, name: '' }] }, '足す');
      st.setView({ cutId: cut.id });
      const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const out = {};
      for (const pick of [{ kind: 'face', itemId: actor.id, id: 'f1' }, { kind: 'skin', itemId: actor.id, t: 0.5 }, { kind: 'mouth', lineId: line.id, i: 1 }, { kind: 'marker', id: 'mk1' }]) {
        st.setView({ pick }); await frame();
        for (const step of [1, 2, 3, 4, 5, 6]) { st.setView({ step }); await frame(); }
        out[pick.kind] = JSON.stringify(st.view.pick) === JSON.stringify(pick);
      }
      const frames = st.project.cuts.reduce((a, c) => a + c.duration, 0) * st.project.fps;
      st.setView({ range: [10, 1e6] }); await frame(); out.range = [st.view.range[0], Math.abs(st.view.range[1] - frames) < 1.5];
      st.undo(); await frame(); out.after = st.view.pick.kind;
      return out;
    })()`);
    check('表情・衣装・口・目印を選んでも、どの段でも選びが外れない', r.face && r.skin && r.mouth && r.marker, js(r));
    check('長すぎる範囲は全体の終わりまで・目印を消す（元に戻す）と選びも外れる', same(r.range, [10, true]) && r.after === 'none', js(r));
  });

  await step('K', '引いた・音を差し替えた直後に読み直す', async () => {
    await fresh(p);
    await addMotion(p, 'user-wire0009');
    await put(p, 'user-wire0009', 20, { channels: 2 });
    await until(p, 's.length === 1');
    /** 書いたばかりの所（次に書くのは 0.3 秒あけてから）で code を動かして、すぐに読み直す。読み直した後の音を返す。 */
    const last = async (code, before = '') => {
      await p.ev(`(async () => {
        const turn = (o) => D.guide.set('user-wire0009', { ...D.guide.get('user-wire0009'), ...o }); ${before}
        turn({ offset: 1 }); await new Promise((r) => setTimeout(r, 100)); ${code} return true;
      })()`);
      await p.again();
      return p.ev(`(() => { const g = D.guide.get('user-wire0009'); return [g.name, g.pcm.length, g.offset, g.volume]; })()`);
    };
    const moved = await last(`turn({ offset: -1.5, volume: 0.4 });`);
    check('ずれと音量は、最後の値が残る', same(moved, ['声', 960000, -1.5, 0.4]), js(moved));
    const swapped = await last(`turn({ offset: 2 }); D.guide.set('user-wire0009', next);`, `const next = ${sound(60, { name: '差し替え', channels: 2, offset: -3 })};`);
    check('差し替えた音が残る', same(swapped, ['差し替え', 2880000, -3, 1]), js(swapped));
  });

  /** 名前つきの動きを 1 つ足して、id を返す。 */
  const named = (q, id, name) => q.ev(`D.store.addMotion({ version: 1, id: ${js(id)}, name: ${js(name)}, family: 'humanoid', views: ['front'], duration: 2, loop: true, tracks: [{ bone: 'head', prop: 'rot', keys: [{ t: 0, v: 0 }, { t: 1, v: 12 }, { t: 2, v: 0 }] }], builtin: false }, '足す'), true`);
  /** 札の「…」から item を押す。 */
  const ownMenu = async (q, id, item) => {
    await q.ev(`[...document.querySelectorAll('.rm-own-card')].find((c) => c.querySelector('.rm-own-main').dataset.motion === ${js(id)}).querySelector('.rm-own-more').click(), true`);
    await sleep(150);
    await q.ev(`[...document.querySelectorAll('[role="menuitem"]')].find((b) => b.getClientRects().length && b.textContent.trim() === ${js(item)}).click(), true`);
    await sleep(200);
  };
  /** 動きに敷いた音の写し（名前の順・標本は Int16 に直して足した値と、鳴らし方）。 */
  const SOUNDS = `D.store.motions.filter((m) => D.guide.get(m.id)).map((m) => { const g = D.guide.get(m.id); return { m: m.name, name: g.name, text: g.text ?? null, offset: g.offset, volume: g.volume, n: g.pcm.length, sum: g.pcm.channels.map((c) => c.reduce((h, v) => (Math.imul(h, 31) + Math.round(v * 32767)) | 0, 7)) }; }).sort((a, b) => (a.m < b.m ? -1 : 1))`;
  /** Ctrl+S を押して、保存した物を受け取る。 */
  const keep = async (q) => {
    await q.ev(`(() => { window.__dl = null; document.getElementById('toast').hidden = true; if (window.__dlOn) return true; window.__dlOn = true; const oc = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (!this.download) return oc.call(this); const name = this.download; fetch(this.href).then((r) => r.arrayBuffer()).then((b) => { let s = ''; const u = new Uint8Array(b); for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); window.__dl = { name, b64: btoa(s) }; }); }; return true; })()`);
    for (const type of ['rawKeyDown', 'keyUp']) await q.send('Input.dispatchKeyEvent', { type, key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, modifiers: 2 });
    await q.waitFor(`window.__dl !== null`, 60000, '保存');
    await sleep(300);
    return { ...(await q.ev('window.__dl')), told: await toast(q) };
  };
  const fileOf = (d) => `new File([Uint8Array.from(atob(${js(d.b64)}), (c) => c.charCodeAt(0))], ${js(d.name)})`;

  await step('L', '声つきの動きを保存して、何も無いブラウザで開く', async () => {
    await fresh(p);
    await p.ev(`D.actions.loadSample().then(() => true)`);
    await p.waitFor(`!!D.store.character`, 20000, 'サンプルが入る');
    await named(p, 'user-wire00a1', 'あいさつ'); await named(p, 'user-wire00a2', '曲つき'); await named(p, 'user-wire00a4', '音なし');
    await put(p, 'user-wire00a1', 1.5, { name: 'こんにちは', offset: 0.25, volume: 0.8, text: 'こんにちは、元気？' });
    await put(p, 'user-wire00a2', 2, { name: '曲', channels: 2, offset: -0.5, volume: 0.3 });
    await p.ev(`D.store.setView({ step: 3, animId: 'user-wire00a1' }), true`);
    await sleep(300);
    await ownMenu(p, 'user-wire00a1', '複製');
    const want = await p.ev(SOUNDS);
    check('声つきの動きが 3 つ（1 つは複製）', want.length === 3, want.map((x) => x.m).join());
    const am = await keep(p);
    check('.amchar を保存した知らせは前と同じ', /\.amchar を保存しました$/.test(am.told), am.told);
    const parts = Buffer.from(am.b64, 'base64').toString('latin1').match(/sounds\/\d+\.wavRIFF/g) ?? [];
    check('音は WAV で入る・複製した音は 1 つだけ', parts.length === 2, parts.join());
    // ④ 書き出しの「キャラクター」も、同じ .amchar
    await p.ev(`(window.__dl = null, D.store.setView({ step: 4 }), true)`);
    await sleep(300);
    await p.ev(`(document.querySelector('.re-kinds button[data-kind="package"]').click(), true)`);
    await sleep(100);
    await p.ev(`([...document.querySelectorAll('.rs-go')].find((b) => b.getClientRects().length && b.textContent === '書き出す').click(), true)`);
    await p.waitFor(`window.__dl !== null`, 60000, '④ の書き出し');
    check('④ 書き出しの「キャラクター」にも、同じ音が入る', (await p.ev('window.__dl.b64')) === am.b64, (Buffer.from(await p.ev('window.__dl.b64'), 'base64').toString('latin1').match(/sounds\/\d+\.wavRIFF/g) ?? []).join());
    await p.ev(`D.store.setView({ step: 3, animId: 'user-wire00a1' }), true`);
    // 同じブラウザで開き直す: 同じ動きは増えず、今の音を上書きしない・消した音だけが戻る
    await p.ev(`(D.guide.set('user-wire00a1', { ...D.guide.get('user-wire00a1'), offset: 1 }), D.guide.set('user-wire00a2', null), true)`);
    await p.ev(`D.actions.openFile(${fileOf(am)}).then(() => true)`);
    const again = await p.ev(`[D.store.motions.length, D.guide.get('user-wire00a1').offset, D.guide.get('user-wire00a2')?.offset ?? null]`);
    check('同じ物を開き直すと: 動きは増えない・直したずれはそのまま・無くなっていた音は戻る', same(again, [4, 1, -0.5]), `${js(again)} ${await toast(p)}`);
    await p.ev(`(D.guide.set('user-wire00a1', { ...D.guide.get('user-wire00a1'), offset: 0.25 }), true)`);

    // まっさらなブラウザで .amchar を開く
    await fresh(p);
    await p.ev(`D.actions.openFile(${fileOf(am)}).then(() => true)`);
    await p.waitFor(`!!D.store.character`, 20000, '開く');
    await sleep(200);
    const told = await toast(p);
    check('音・ずれ・音量・文が同じ', same(await p.ev(SOUNDS), want), js(await p.ev(SOUNDS)));
    check('知らせに、声・音つきの数が出る', told === '自分の動きを 4 個足しました（声・音つき 3 個）', told);
    await p.ev(`D.store.setView({ step: 3, animId: 'user-wire00a1', playing: false }), true`);
    await sleep(300);
    await p.shot('L-opened');
    check('一覧に音の印が出る', (await p.ev(`document.querySelectorAll('.rm-own-card.has-sound').length`)) === 3);
    check('開いた直後の「元に戻す」は、押せないまま', !(await p.ev(`D.store.canUndo`)));
    // 鳴る: 再生を押すと、その長さの音がステージの音の口から出る
    await p.ev(`(() => { window.__played = []; const st = AudioBufferSourceNode.prototype.start; AudioBufferSourceNode.prototype.start = function (...a) { if (this.buffer) window.__played.push([this.buffer.length, this.buffer.sampleRate, Math.max(...this.buffer.getChannelData(0).subarray(0, 48000))]); return st.apply(this, a); }; return true; })()`);
    for (const type of ['mousePressed', 'mouseReleased']) await p.send('Input.dispatchMouseEvent', { type, x: 640, y: 20, button: 'left', clickCount: 1 });
    await p.ev(`D.store.setView({ playing: true }), true`);
    check('再生すると鳴る', await p.waitFor(`window.__played.some(([n, r, peak]) => Math.abs(n / r - 1.5) < 0.01 && peak > 0.4)`, 10000, '鳴る').then(() => true, () => false), js(await p.ev(`window.__played.slice(0, 3)`)));
    await p.ev(`D.store.setView({ playing: false }), true`);
    await until(p, 's.length === 3');
    await p.again();
    check('読み直しても残る', same(await p.ev(SOUNDS), want));
    await p.ev(`D.actions.openFile(${fileOf(am)}).then(() => true)`);
    await p.waitFor(`!!D.store.character`, 20000, '開く');
    await p.ev(`D.store.setView({ step: 3, animId: 'user-wire00a1', playing: false }), true`);
    await sleep(300);
    await ownMenu(p, 'user-wire00a1', '書き出す');
    check('.ammotion に書き出すと、声・音は入らない事を言う', /あいさつ\.ammotion を保存しました。声・音は入りません。「…」の「音を WAV で保存」で残せます/.test(await toast(p)), await toast(p));

    // .amproj（最初の画面で Ctrl+S）→ まっさらなブラウザで開く
    await p.ev(navTo('import'));
    await sleep(400);
    const work = await keep(p);
    check('.amproj を保存する', /\.amproj$/.test(work.name) && /\.amproj を保存しました/.test(work.told), `${work.name} ${work.told}`);
    await fresh(p);
    await p.ev(navTo('import'));
    await p.ev(`(() => { const i = document.getElementById('work-input'); const d = new DataTransfer(); d.items.add(${fileOf(work)}); i.files = d.files; i.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await p.waitFor(`!!D.store.character`, 30000, '作品が開く');
    await sleep(300);
    check('.amproj でも、音・ずれ・音量・文が同じ', same(await p.ev(SOUNDS), want), js(await p.ev(SOUNDS)));
    await p.waitFor(`/を開きました/.test(document.getElementById('toast').textContent)`, 20000, '開いた知らせ');
    const opened = await toast(p);
    check('作品を開いた知らせに、足した動きと声の数も入る', opened === `${work.name} を開きました。自分の動きを 4 個足しました（声・音つき 3 個）`, opened);
  });

  await step('N', 'ほかの窓で敷いた声が、開き直さなくても載り、.amchar に入る', async () => {
    await fresh(p);
    await p.ev(`D.actions.loadSample().then(() => true)`); await p.waitFor(`!!D.store.character`, 20000, 'サンプルが入る');
    await named(p, 'user-wire00b1', 'もとの動き');
    const w = await openPage(); await w.go(); await w.into('rig');
    await named(w, 'user-wire00b2', '声つき'); await put(w, 'user-wire00b2', 1.5, { name: 'こんにちは', offset: 0.25, volume: 0.8, text: 'こんにちは' });
    await put(w, 'user-wire00b1', 1, { name: '曲', channels: 2 }); // 動きは直さずに、音だけを敷く
    const got = await p.waitFor(`!!D.guide.get('user-wire00b1') && !!D.guide.get('user-wire00b2')`, 10000, '音が載る').then(() => true, () => false);
    check('ほかの窓で敷いた音が 2 つとも載る', got && same(await p.ev(SOUNDS), await w.ev(SOUNDS)), js(await p.ev(SOUNDS)));
    await p.ev(`D.store.setView({ step: 3, animId: 'user-wire00b2', playing: false }), true`); await sleep(300);
    check('一覧に音の印が出る', (await p.ev(`document.querySelectorAll('.rm-own-card.has-sound').length`)) === 2); await p.shot('N-other-window');
    const am = await keep(p), all = await p.ev(SOUNDS);
    await put(p, 'user-wire00b2', 0.5, { name: 'こちらの声' }); await put(w, 'user-wire00b2', 0.7, { name: 'あちらの声' }); await w.ev(`(D.guide.set('user-wire00b1', null), true)`);
    await p.waitFor(`!D.guide.get('user-wire00b1')`, 10000, '消した音が消える').catch(() => {});
    check('この窓で敷き直した声は替えない・あちらで消した音は消える', (await p.ev(`D.store.motions.map((m) => D.guide.get(m.id)?.name ?? '-').join()`)) === '-,こちらの声', await p.ev(`D.store.motions.map((m) => D.guide.get(m.id)?.name ?? '-').join()`));
    await w.close();
    await fresh(p); await p.ev(`D.actions.openFile(${fileOf(am)}).then(() => true)`); await p.waitFor(`!!D.store.character`, 20000, '開く'); await sleep(200);
    check('保存した .amchar に、ほかの窓で敷いた声が入っている', all.length === 2 && same(await p.ev(SOUNDS), all), js(await p.ev(SOUNDS)));
  });

  await step('O', '声つきの .amchar を、09 一括と MCP の道で書き直しても、声が残る', async () => {
    await fresh(p);
    await p.ev(`D.actions.loadSample().then(() => true)`); await p.waitFor(`!!D.store.character`, 20000, 'サンプルが入る');
    await named(p, 'user-wire00c1', 'あいさつ'); await put(p, 'user-wire00c1', 1.5, { name: 'こんにちは', offset: 0.25, volume: 0.8, text: 'こんにちは' });
    const want = await p.ev(SOUNDS), am = await keep(p);
    const reopen = async (b64, name) => { await fresh(p); await p.ev(`D.actions.openFile(${fileOf({ b64, name })}).then(() => true)`); await p.waitFor(`!!D.store.character`, 20000, '開く'); await sleep(200); return p.ev(SOUNDS); };
    // 09: アニメの「一括へ送る」→「キャラクター」だけを ZIP で
    const press = (sel) => p.ev(`(document.querySelector(${js(sel)}).click(), true)`), B = '#batch-stage .rb-root', P = '#batch-panel .rb-side';
    await press('.rig-more'); await sleep(150); await p.ev(`([...document.querySelectorAll('.rig-menu .rig-mi')].find((e) => e.textContent.trim() === '一括へ送る').click(), true)`);
    await p.waitFor(`document.querySelectorAll('${B} tbody tr').length === 1`, 20000, '09 に 1 体入る');
    await press(`${P} [role="radiogroup"][aria-label="保存先"] button[data-bv="zip"]`);
    await p.ev(`(() => { for (const e of document.querySelectorAll('${P} [data-kind] input')) if (e.checked !== (e.closest('[data-kind]').dataset.kind === 'package')) e.click(); return true; })()`);
    await press(`${P} [data-rba="go"]`); await p.waitFor(`!document.querySelector('${B} [data-rb="foot-done"]').hidden`, 60000, '一括の終わり'); await sleep(200);
    await p.ev(`(window.__dl = null, true)`); await press(`${B} [data-rba="zip"]`); await p.waitFor(`window.__dl !== null`, 30000, 'ZIP');
    const { unzip } = await import(new URL('../src/util/unzip.ts', import.meta.url).href);
    const inZip = (await unzip(new Uint8Array(Buffer.from(await p.ev('window.__dl.b64'), 'base64')))).find((e) => /\.amchar$/.test(e.name));
    check('一括で書き直した .amchar に、声が残る（標本・ずれ・音量・文）', !!inZip && same(await reopen(Buffer.from(inZip.data).toString('base64'), 'batch.amchar'), want), inZip?.name);
    // MCP
    const box = join(opt.out, 'mcp'); rmSync(box, { recursive: true, force: true }); mkdirSync(join(box, 'in'), { recursive: true }); writeFileSync(join(box, 'in', 'hito.amchar'), Buffer.from(am.b64, 'base64'));
    const mcp = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', fileURLToPath(new URL('../tools/mcp/server.ts', import.meta.url)), '--folder', box, '--ai', DEAD_AI], { stdio: ['pipe', 'pipe', 'ignore'] });
    let said = ''; mcp.stdout.setEncoding('utf8'); mcp.stdout.on('data', (d) => { said += d; }); const ended = new Promise((r) => mcp.on('close', r));
    const ask = (id, method, params) => mcp.stdin.write(`${js({ jsonrpc: '2.0', id, method, params })}\n`);
    ask(1, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } }); ask(2, 'tools/call', { name: 'export_characters', arguments: { input: 'in', kinds: ['package'], out: 'out' } });
    const answer = () => said.split('\n').slice(0, -1).map((l) => JSON.parse(l)).find((m) => m.id === 2)?.result; for (let i = 0; i < 600 && !answer(); i++) await sleep(100);
    const r = answer(); mcp.stdin.end(); await Promise.race([ended, sleep(5000)]); mcp.kill();
    const dir = r?.structuredContent?.units?.[0]?.dir; const made = dir ? readFileSync(join(box, 'out', dir, '人形.amchar')).toString('base64') : null;
    check('MCP で書き直した .amchar にも、声が残る', !!made && same(await reopen(made, 'mcp.amchar'), want), r?.content?.[0]?.text ?? 'こたえなし');
  });

  await step('M', '敷ける音の量を超えた時は、どの動きの声が消えたかを言う', async () => {
    await fresh(p);
    for (let i = 0; i < 42; i++) await named(p, `user-wire1${String(i).padStart(3, '0')}`, `声${i}`);
    // 複製は数えない: 同じ音を 41 個の動きに敷いても残る
    await put(p, 'user-wire1000', 1);
    await p.ev(`(() => { for (let i = 1; i < 41; i++) D.guide.copy('user-wire1000', 'user-wire1' + String(i).padStart(3, '0')); return true; })()`);
    check('複製で 41 個にしても、どの声も残る', (await p.ev(SOUNDS)).length === 41);
    await p.ev(`(D.store.motions.forEach((m) => D.guide.set(m.id, null)), true)`);
    // 60 秒・2 本の違う音を 41 本（標本は同じ配列を見るだけ。置き場には書かせない）
    const many = await p.ev(`(async () => { const told = []; const see = new MutationObserver(() => told.push(document.getElementById('toast').textContent)); see.observe(document.getElementById('toast'), { childList: true, characterData: true, subtree: true }); const real = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function () { throw new Error('書かない'); }; const c = new Float32Array(2880000); for (let i = 0; i < 41; i++) D.guide.set('user-wire1' + String(i).padStart(3, '0'), { name: '長い声', pcm: { channels: [c, c], length: 2880000 }, offset: 0, volume: 1 }); await new Promise((r) => setTimeout(r, 50)); see.disconnect(); IDBObjectStore.prototype.put = real; return { told, left: D.store.motions.filter((m) => D.guide.get(m.id)).length }; })()`);
    check('量を超えたら、古い声を捨てて名前を言う', many.left === 40 && many.told.filter((t) => /の声を/.test(t)).join() === '「声0」の声を、いっぱいになったので消しました。要る声は WAV で保存してください', js(many));
  });

  await step('J', 'コンソールのエラー 0', async () => {
    const errs = consoleErrors.filter((e) => !/ERR_CONNECTION_REFUSED|127\.0\.0\.1:5184|Failed to load resource/.test(e));
    check(`エラー ${errs.length} 件`, errs.length === 0, errs.slice(0, 3).join(' / '));
  });

  console.log('\n==== 結果 ====');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.letter}] ${r.title}`);
  console.log(failed ? `FAIL（${failed} 件）` : 'ALL PASS');
}

try { await main(); } catch (e) { console.error('e2e-pro-wire 失敗:', e.message); failed++; }
await cleanup();
process.exit(failed ? 1 : 0);
