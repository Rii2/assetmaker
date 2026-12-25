// Run with: node --experimental-strip-types --no-warnings tests/ai-gate.test.ts
// 公開ページ（localhost・127.0.0.1 以外）では、押すまで利用者の PC の AI サーバを見に行かない。
import { aiAllowed, askAi, health, isLocalPage } from '../src/restore/client.ts';
import { autosplitHealth } from '../src/see-through/client.ts';
import { createFaceLink } from '../src/ai/face-client.ts';

let failures = 0;
function check(name: string, ok: boolean) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) failures++;
}

check('localhost と 127.0.0.1 は手元', isLocalPage('localhost') && isLocalPage('127.0.0.1'));
check('公開の場所は手元ではない', !isLocalPage('rii2.github.io') && !isLocalPage('192.168.0.2'));

const calls: string[] = [];
globalThis.fetch = (async (u: string | URL | Request) => { calls.push(String(u)); throw new Error('down'); }) as typeof fetch;
(globalThis as { location?: unknown }).location = { hostname: 'rii2.github.io' };

await health().catch(() => {});
const split = await autosplitHealth('http://127.0.0.1:5181');
await createFaceLink().stop(); // 顔を読む係を止める知らせも、見に行く前は出さない
check('公開ページ: 開いただけでは見に行かない', !aiAllowed() && calls.length === 0 && split.reason === 'unreachable');
askAi();
await health().catch(() => {});
await autosplitHealth('http://127.0.0.1:5181');
check('公開ページ: AI の操作を押した後は見に行く', aiAllowed() && calls.length === 2);

const why = await createFaceLink().status().then(() => '', (e: Error) => e.message);
check('公開ページ: カメラを押して届かない時も、「起こして」ではなく手元で動かす案内', calls.length === 3 && why === 'AI の機能は、手元で動かすと使えます');

if (failures) process.exit(1);
