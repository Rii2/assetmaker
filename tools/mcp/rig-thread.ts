// キャラクターの書き出しのスレッド。中身は画面のアニメと同じ（src/rig/handler.ts）。動画（mp4・webm）は、ブラウザの機能が要るので作れない。
import { readFileSync } from 'node:fs';
import { parentPort } from 'node:worker_threads';
import { createRigHandler } from '../../src/rig/handler.ts';
import { browserPng } from '../../src/rig/png-browser.ts';
import type { RigRequest } from '../../src/rig/types.ts';

const port = parentPort!;
const text = (n: string): string => readFileSync(new URL(`../../src/rig/web/${n}`, import.meta.url), 'utf8');
const handler = createRigHandler({
  png: browserPng, gameFiles: { player: text('amrig-player.js'), partsPlayer: text('amparts-player.js'), demo: text('demo.html') },
  post: (reply, transfer) => port.postMessage(reply, (transfer ?? []) as unknown as Parameters<typeof port.postMessage>[1]),
});
port.on('message', (m: RigRequest) => { void handler.handle(m); });
