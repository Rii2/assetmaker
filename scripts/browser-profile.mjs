// 試験で起こすブラウザのプロフィール（一時フォルダ）の作成と後片付け（e2e-*.mjs と shot.mjs が使う）。
// 消し損ねを黙って見逃すと一時フォルダに何十 GB も溜まるので、ここ 1 か所にまとめる。
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

/** この部品が作る（作ってきた）名前だけを古い残りとみなす。ほかの物には触らない。 */
export const PREFIXES = ['e2e-edge-', 'e2e-view-edge-', 'shot-edge-'];
const OURS = new RegExp(`^(${PREFIXES.join('|')})[A-Za-z0-9]{6}$`);
const STALE_MS = 3 * 24 * 60 * 60 * 1000;
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const open = new Map(); // dir → ブラウザの子プロセス（まだ消していない物）
let swept = false;
let hooked = false;

/** 中身の合計バイト。読めない物は数えない。 */
export function sizeOf(path) {
  try {
    const s = lstatSync(path);
    if (!s.isDirectory()) return s.size;
    return readdirSync(path).reduce((n, f) => n + sizeOf(join(path, f)), 0);
  } catch {
    return 0;
  }
}
const mb = (n) => `${(n / 1e6).toFixed(1)} MB`;

/** 決めた前置きの名前で 3 日より古いフォルダを消す（走っている試験は 15 分で切れるので当たらない）。 */
export function sweepStale(root = tmpdir(), now = Date.now(), log = console.log) {
  let removed = 0, bytes = 0;
  const left = [];
  for (const name of readdirSync(root)) {
    if (!OURS.test(name)) continue;
    const dir = join(root, name);
    let s;
    try { s = lstatSync(dir); } catch { continue; }
    if (!s.isDirectory() || now - s.mtimeMs < STALE_MS) continue;
    const size = sizeOf(dir);
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 }); } catch { /* 下で数える */ }
    if (existsSync(dir)) left.push(name);
    else { removed++; bytes += size; }
  }
  if (removed) log(`[後片付け] 3 日より古い試験の残りを ${removed} 個消しました（${mb(bytes)}）`);
  if (left.length) log(`[後片付け] 消せない古い残りが ${left.length} 個あります: ${left.slice(0, 5).join(', ')}`);
  return { removed, bytes, left };
}

/**
 * プロフィールを作る。env をブラウザの spawn に渡すと、ブラウザが一時フォルダに作る物（scoped_dir など）も
 * プロフィールの中に入り、まとめて消える。
 */
export function createProfile(prefix = 'e2e-edge-') {
  if (!swept) { swept = true; try { sweepStale(); } catch (e) { console.log(`[後片付け] 古い残りを調べられません: ${e.message}`); } }
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const tmp = join(dir, 'tmp');
  mkdirSync(tmp);
  open.set(dir, null);
  // 途中で落ちて cleanup に来なかったときの受け皿
  if (!hooked) { hooked = true; process.on('exit', () => { for (const [d, c] of open) finish(c, d); }); }
  return { dir, env: { ...process.env, TEMP: tmp, TMP: tmp, TMPDIR: tmp } };
}

const killTree = (child) => {
  if (!child?.pid) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else child.kill('SIGKILL');
};

/** 起こした物が立ち直って別の PID になった場合に、このプロフィールを掴んでいる物だけを止める。 */
const killHolders = (dir) => {
  if (process.platform !== 'win32') return;
  const q = `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*${basename(dir)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`;
  spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', q], { stdio: 'ignore', windowsHide: true, timeout: 20000 });
};

/** 消すのを数回やり直し、残ったら名前と大きさを知らせる。 */
function finish(child, dir) {
  if (child && child.exitCode === null && child.signalCode === null) killTree(child);
  for (let i = 0; i < 6 && existsSync(dir); i++) {
    if (i === 2) killHolders(dir);
    if (i) pause(300 * i);
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch { /* やり直す */ }
  }
  open.delete(dir);
  if (!existsSync(dir)) return true;
  console.log(`[後片付け] 消せずに残りました: ${dir}（${mb(sizeOf(dir))}）`);
  return false;
}

/** ブラウザを止め、終わるのを待ってから（最大 10 秒）プロフィールを消す。消せたら true。 */
export async function removeProfile(child, dir) {
  open.set(dir, child);
  if (child && child.exitCode === null && child.signalCode === null) {
    const gone = new Promise((res) => child.once('exit', res));
    killTree(child);
    let timer;
    await Promise.race([gone, new Promise((res) => { timer = setTimeout(res, 10000); })]);
    clearTimeout(timer);
  }
  await new Promise((r) => setTimeout(r, 300));
  return finish(child, dir);
}
