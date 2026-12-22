// tests/*.test.ts を全部流す（npm run test:all）。1 本落ちても最後まで流し、落ちた物をまとめて出す。
//
//   node scripts/test-all.mjs [--shard 1/2] [名前 …]      例: node scripts/test-all.mjs rig-io rig-engine
//
// 試験は tests/ に置くだけで拾われる（package.json に書き足さない。書き忘れと、枝どうしの衝突を避けるため）。
// 速さを見る検査があるので、既定では 1 本ずつ流す。
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
let shard = null;
const names = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--shard') {
    const m = /^(\d+)\/(\d+)$/.exec(argv[++i] ?? '');
    if (!m || +m[1] < 1 || +m[1] > +m[2]) throw new Error('--shard は 1/2 の形で');
    shard = { i: +m[1] - 1, n: +m[2] };
  } else if (argv[i].startsWith('--')) throw new Error(`知らない引数: ${argv[i]}`);
  else names.push(argv[i]);
}
const all = readdirSync(join(ROOT, 'tests')).filter((f) => f.endsWith('.test.ts')).map((f) => f.slice(0, -'.test.ts'.length)).sort();
for (const n of names) if (!all.includes(n)) throw new Error(`試験がありません: ${n}`);
const list = (names.length ? names : all).filter((_, i) => !shard || i % shard.n === shard.i);

const failed = [];
for (const n of list) {
  console.log(`\n######## ${n}`);
  const t = Date.now();
  const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', join('tests', `${n}.test.ts`)], { cwd: ROOT, stdio: 'inherit' });
  const ok = r.status === 0;
  console.log(`######## ${n}: ${ok ? 'OK' : `NG（終了コード ${r.status ?? r.signal}）`} ${((Date.now() - t) / 1000).toFixed(1)} 秒`);
  if (!ok) failed.push(n);
}
console.log(`\n==== ${list.length} 本中 ${list.length - failed.length} 本 OK${failed.length ? `・NG: ${failed.join(', ')}` : ''}`);
process.exit(failed.length ? 1 : 0);
