// vite.config.ts の AI サーバの起こし方の試験。vite は設定が変わると「新しいサーバを作る → 古いサーバを閉じる」の順で入れ替えるので、
// その後も AI サーバが動いていること（古い側が止めたきりにならないこと）を見る。
import { EventEmitter } from 'node:events';
import { chmodSync, copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { waitPortFree } from '../vite.config.ts';

let bad = 0;
const check = (name: string, ok: boolean, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); if (!ok) bad++; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- 待ち方だけ
{
  let n = 0;
  check('waitPortFree: 空いていればすぐ true', await waitPortFree(async () => { n++; return false; }, () => false, 5, 1) && n === 1);
  n = 0;
  check('waitPortFree: 途中で空けば true', await waitPortFree(async () => ++n < 3, () => false, 5, 1) && n === 3);
  n = 0;
  check('waitPortFree: ずっと使用中なら false（別の誰かの物）', !(await waitPortFree(async () => { n++; return true; }, () => false, 5, 1)) && n === 5);
  n = 0;
  check('waitPortFree: 待つ間に閉じられたら起こさない', !(await waitPortFree(async () => ++n < 3, () => n >= 2, 5, 1)) && n === 2);
  check('waitPortFree: 調べている間に閉じられても起こさない', !(await waitPortFree(async () => { n = 9; return false; }, () => n === 9, 5, 1)));
}

// ---- 本物のプラグインで入れ替える（偽の python は sh の台本なので Windows では飛ばす）
if (process.platform === 'win32') console.log('SKIP  vite の入れ替え（偽の python を置けない）');
else {
  const dir = fileURLToPath(new URL('./out/vite-ai/', import.meta.url));   // node_modules が見える所に置く
  rmSync(dir, { recursive: true, force: true });
  try {
    const bin = join(dir, 'ai-server', '.venv', 'Scripts');
    mkdirSync(bin, { recursive: true });
    copyFileSync(new URL('../vite.config.ts', import.meta.url), join(dir, 'vite.config.ts'));
    copyFileSync(new URL('../vite-my-characters.ts', import.meta.url), join(dir, 'vite-my-characters.ts'));
    writeFileSync(join(dir, 'package.json'), '{"type":"module","version":"0"}');
    const fake = join(bin, 'python.exe');
    writeFileSync(fake, `#!/bin/sh\nexec "${process.execPath}" -e 'require("node:net").createServer((s) => s.end()).listen(+process.env.ASSETMAKER_AI_PORT, "127.0.0.1")'\n`);
    chmodSync(fake, 0o755);
    const port = await new Promise<number>((res) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); }); });
    process.env.ASSETMAKER_AI_PORT = String(port);
    delete process.env.ASSETMAKER_AI;
    const up = () => new Promise<boolean>((res) => { const s = createConnection({ host: '127.0.0.1', port }); s.once('connect', () => { s.destroy(); res(true); }); s.once('error', () => res(false)); });
    const until = async (want: boolean, ms: number) => { const t = Date.now(); while (Date.now() - t < ms) { if (await up() === want) return true; await sleep(100); } return false; };
    type Hook = (server: { httpServer: EventEmitter }) => void;
    // vite は入れ替えのたびに設定を読み直す（モジュールの変数は引き継がれない）
    const start = async (n: number) => {
      const m = await import(`${pathToFileURL(join(dir, 'vite.config.ts')).href}?${n}`) as { default: { plugins: { configureServer: Hook }[] } };
      const http = new EventEmitter();
      m.default.plugins[0].configureServer({ httpServer: http });
      return http;
    };
    const first = await start(1);
    check('最初の起動で AI サーバが起きる', await until(true, 10_000));
    const second = await start(2);          // 新しいサーバを作る（まだ古い AI サーバが居る）
    await sleep(300);
    first.emit('close');                    // それから古いサーバを閉じる
    await until(false, 3_000);
    check('入れ替えの後も AI サーバが動いている', await until(true, 10_000));
    second.emit('close');
    check('最後に閉じれば止まる', await until(false, 5_000));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
console.log(bad ? `${bad} 件失敗` : 'ALL PASS');
process.exit(bad ? 1 : 0);
