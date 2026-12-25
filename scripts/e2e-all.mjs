// 画面の通し（scripts/e2e-*.mjs）をまとめて流す。dist を vite preview で開き、1 本ずつ順に走らせて、最後に表を出す。
//
//   npm run build && npm run e2e                 … 全部
//   node scripts/e2e-all.mjs rig rig-studio      … 選んだ物だけ
//   node scripts/e2e-all.mjs --group 1/6         … GitHub Actions で分けて流すとき（下の GROUPS。書いていない通しは最後の組に入る）
//
// AI サーバは使わない（ASSETMAKER_AI=off。e2e-parts は中の偽サーバ）。本物の AI が要る手順は、これまでどおり各通しを --ai-url で流す。
// ブラウザは Edge。別の場所の物を使うときは EDGE_PATH。出力とスクリーンショットは tests/out/e2e/<名前>/。
import { spawn } from 'node:child_process';
import { appendFileSync, createWriteStream, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'tests', 'out', 'e2e');
const LIMIT_MS = 15 * 60 * 1000;
/** 通しごとに足す引数。書いていない物は --url と --out-dir だけで流す。 */
const FIX = join(ROOT, 'tests', 'fixtures');
const EXTRA = {
  batch: ['--ai-off'],
  cutout: ['--ai-off', '--ai-url', 'http://127.0.0.1:5184'],
  layers: ['--ai-off', '--ai-url', 'http://127.0.0.1:5184'],
  parts: ['--mock-ai'],
  restore: ['--ai-off', '--ai-url', 'http://127.0.0.1:5184', '--image', join(FIX, 'restore', 'full-w.png'), '--psd', join(FIX, 'layers', 'lea-layers.psd')],
  view: ['--ai-off'],
};

const all = readdirSync(join(ROOT, 'scripts')).map((f) => /^e2e-(.+)\.mjs$/.exec(f)?.[1]).filter((n) => n && n !== 'all').sort();
const GROUPS = [['vecopt', 'restore', 'rig-timeline'], ['layers', 'cutout'], ['view', 'parts'], ['color', 'batch'], ['shell', 'presets', 'rig'],
  ['pro-stage', 'pro-live', 'pro-timeline'], ['pro-curve', 'pro-motion', 'pro-intake'], ['pro-scene-tl', 'pro-scene-voice', 'pro-carry'],
  ['rig-studio', 'rig-parts', 'rig-stage', 'rig-motion']]; // 最後の組が、ここに書いていない物も全部流す
let names = process.argv.slice(2);
if (names[0] === '--group') {
  const m = /^(\d+)\/(\d+)$/.exec(names[1] ?? '');
  if (!m || +m[2] !== GROUPS.length || +m[1] < 1 || +m[1] > GROUPS.length) throw new Error(`--group は 1/${GROUPS.length} 〜 ${GROUPS.length}/${GROUPS.length}`);
  names = GROUPS[+m[1] - 1].filter((n) => all.includes(n));
  if (+m[1] === GROUPS.length) names.push(...all.filter((n) => !GROUPS.flat().includes(n)));
}
for (const n of names) if (!all.includes(n)) throw new Error(`通しがありません: ${n}（ある物: ${all.join(', ')}）`);
if (!existsSync(join(ROOT, 'dist', 'index.html'))) throw new Error('dist がありません。先に npm run build');

const port = await new Promise((res, rej) => { const s = createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const url = `http://127.0.0.1:${port}/`;
const server = spawn(process.execPath, [join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
  { cwd: ROOT, stdio: 'ignore', env: { ...process.env, ASSETMAKER_AI: 'off', ASSETMAKER_CHARACTERS: join(OUT, 'no-characters') } }); // 手元の my-characters/ が、ほかの通しの画面に出ないように
let up = false;
for (let i = 0; i < 100 && !up; i++) { up = await fetch(url).then((r) => r.ok, () => false); if (!up) await new Promise((r) => setTimeout(r, 200)); }
if (!up) { server.kill(); throw new Error('vite preview が起きません'); }

// 通しと Edge の一時ファイルは、この回だけのフォルダに集めて、1 本終わるごとに丸ごと消す（Edge は止めた時に scoped_dir* などを残し、毎日たまると C ドライブがいっぱいになる）
const TMP = join(ROOT, 'tests', 'out', 'tmp', String(process.pid));
const sweep = () => {
  try { rmSync(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch (e) { console.log(`一時フォルダを消せませんでした: ${TMP}（${e.code ?? e.message}）`); }
};
const run = (n) => new Promise((res) => {
  const dir = join(OUT, n);
  mkdirSync(dir, { recursive: true }); mkdirSync(TMP, { recursive: true });
  const log = createWriteStream(join(dir, 'log.txt'));
  const t = Date.now();
  const c = spawn(process.execPath, [join(ROOT, 'scripts', `e2e-${n}.mjs`), '--url', url, '--out-dir', dir, ...(EXTRA[n] ?? [])],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, TEMP: TMP, TMP, TMPDIR: TMP } });
  for (const s of [c.stdout, c.stderr]) s.on('data', (d) => { process.stdout.write(d); log.write(d); });
  const timer = setTimeout(() => { console.log(`時間切れ（${LIMIT_MS / 60000} 分）`); c.kill('SIGKILL'); }, LIMIT_MS);
  c.on('close', (code) => { clearTimeout(timer); log.end(); sweep(); res({ n, code, sec: Math.round((Date.now() - t) / 1000) }); });
});

const rows = [];
for (const n of names.length ? names : all) {
  console.log(`\n######## e2e-${n}`);
  rows.push(await run(n));
}
server.kill();
const lines = rows.map((r) => `| ${r.n} | ${r.code === 0 ? 'OK' : `NG（${r.code ?? '時間切れ'}）`} | ${r.sec} 秒 |`);
console.log(`\n==== 通しのまとめ\n${lines.join('\n')}`);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `| 通し | 結果 | 時間 |\n| --- | --- | --- |\n${lines.join('\n')}\n`);
process.exit(rows.some((r) => r.code !== 0) ? 1 : 0);
