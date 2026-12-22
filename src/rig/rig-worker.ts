// 10 アニメの worker（契約 p9 §6）。中身は handler.ts。ここは受け渡しだけ。
import { createRigHandler } from './handler.ts';
import { browserPng } from './png-browser.ts';
import { webCodecsVideo } from './export/video.ts';
import player from './web/amrig-player.js?raw';
import partsPlayer from './web/amparts-player.js?raw';
import demo from './web/demo.html?raw';
import type { RigReply, RigRequest } from './types.ts';

const scope = self as unknown as { postMessage(m: RigReply, transfer: Transferable[]): void; addEventListener(t: 'message', cb: (e: MessageEvent<RigRequest>) => void): void };
const handler = createRigHandler({ png: browserPng, video: webCodecsVideo, gameFiles: { player, partsPlayer, demo }, post: (reply, transfer) => scope.postMessage(reply, transfer ?? []) });
scope.addEventListener('message', (e) => { void handler.handle(e.data); });
