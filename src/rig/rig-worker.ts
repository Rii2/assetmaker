// 10 アニメの worker（契約 p9 §6）。中身は handler.ts。ここは受け渡しだけ。
import { createRigHandler } from './handler.ts';
import { browserPng } from './png-browser.ts';
import { webCodecsVideo } from './export/video.ts';
import type { RigReply, RigRequest } from './types.ts';

const scope = self as unknown as { postMessage(m: RigReply, transfer: Transferable[]): void; addEventListener(t: 'message', cb: (e: MessageEvent<RigRequest>) => void): void };
const handler = createRigHandler({ png: browserPng, video: webCodecsVideo, post: (reply, transfer) => scope.postMessage(reply, transfer ?? []) });
scope.addEventListener('message', (e) => { void handler.handle(e.data); });
