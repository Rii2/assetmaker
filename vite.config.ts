import { defineConfig, type Plugin } from 'vite';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { fileURLToPath } from 'node:url';
import { myCharacters } from './vite-my-characters.ts';

/**
 * 使用中のポートが空くのを少し待つ。vite は設定が変わると、新しいサーバを作ってから古いサーバを閉じる
 * （古い側の AI サーバが止まるのは、こちらが起きた後）。ずっと使用中なら別の誰かの物なので false。closed が true になったら止める。
 */
export async function waitPortFree(inUse: () => Promise<boolean>, closed: () => boolean, tries = 20, waitMs = 500): Promise<boolean> {
  for (let i = 0; i < tries && !closed(); i++) {
    if (!(await inUse())) return !closed();
    await new Promise((r) => setTimeout(r, waitMs));
  }
  return false;
}

/**
 * `vite dev` / `vite preview` の起動時に AI サーバ (ai-server/, Python) を子プロセスで起こす。
 * 起こさない条件: ASSETMAKER_AI=off / ai-server/.venv が無い / ポート (既定 5181) が使用中。`vite build` では何もしない。
 * ポートは環境変数 ASSETMAKER_AI_PORT で変えられる (サーバ側の設定と同じ名前)。ログは ai-server/.run/server.log。
 */
function assetmakerAi(): Plugin {
  const aiDir = fileURLToPath(new URL('./ai-server/', import.meta.url));
  const python = `${aiDir}.venv/Scripts/python.exe`;
  let child: ChildProcess | null = null;
  let closed = false;

  const stop = () => {
    closed = true;
    const c = child;
    child = null;
    if (!c || c.pid === undefined || c.exitCode !== null) return;
    // Windows の venv は python.exe が実体の python を子として起こす。木ごと止める。
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/T', '/F', '/PID', String(c.pid)], { stdio: 'ignore', windowsHide: true });
    } else {
      c.kill('SIGTERM');
    }
  };

  const portInUse = (port: number) =>
    new Promise<boolean>((resolve) => {
      const s = createConnection({ host: '127.0.0.1', port });
      const done = (v: boolean) => { s.destroy(); resolve(v); };
      s.once('connect', () => done(true));
      s.once('error', () => done(false));
      s.setTimeout(1500, () => done(false));
    });

  const start = async (log: (m: string) => void) => {
    if (child) return;
    if (process.env.ASSETMAKER_AI === 'off') return log('[assetmaker-ai] ASSETMAKER_AI=off のため AI サーバは起こしません');
    if (!existsSync(python)) return log('[assetmaker-ai] ai-server/.venv が無いため AI サーバは起こしません (ai-server で `uv sync`)');
    const port = Number(process.env.ASSETMAKER_AI_PORT) || 5181;
    closed = false;
    if (!(await waitPortFree(() => portInUse(port), () => closed))) return closed ? undefined : log(`[assetmaker-ai] ポート ${port} が使用中のため AI サーバは起こしません`);
    mkdirSync(`${aiDir}.run`, { recursive: true });
    const out = openSync(`${aiDir}.run/server.log`, 'a');
    try {
      child = spawn(python, ['-m', 'assetmaker_ai', 'serve', '--port', String(port), '--parent-pid', String(process.pid)], {
        cwd: aiDir,
        stdio: ['ignore', out, out],
        windowsHide: true,
      });
    } finally {
      closeSync(out);
    }
    child.once('exit', () => { child = null; });
    child.once('error', (e) => { log(`[assetmaker-ai] 起動に失敗: ${e.message}`); child = null; });
    log(`[assetmaker-ai] AI サーバを起こしました (127.0.0.1:${port}, pid ${child.pid})`);
  };

  const hook = (server: { httpServer: { once(ev: 'close', cb: () => void): unknown } | null }) => {
    server.httpServer?.once('close', stop);
    process.once('exit', stop);
    for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => { stop(); process.exit(0); });
    return start((m) => console.log(m));
  };

  return {
    name: 'assetmaker-ai',
    apply: (_config, env) => env.command === 'serve' || (env as { isPreview?: boolean }).isPreview === true,
    configureServer(server) { void hook(server); },
    configurePreviewServer(server) { void hook(server); },
  };
}

const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('./package.json', import.meta.url)), 'utf8')) as { version: string };

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  // Relative base so the build works on GitHub Pages (https://<user>.github.io/<repo>/) and any sub-path.
  base: './',
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2000,
  },
  optimizeDeps: {
    exclude: ['@imagemagick/magick-wasm'],
  },
  plugins: [assetmakerAi(), myCharacters()],
});
