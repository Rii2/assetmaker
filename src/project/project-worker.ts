// 作品ファイルと控えの worker。中身は handler.ts。
import { decodePng, encodePng, streamDeflate, streamInflate } from '../rig/png-browser.ts';
import { createProjectHandler } from './handler.ts';
import type { ProjectReply, ProjectRequest } from './handler.ts';

const scope = self as unknown as { postMessage(m: ProjectReply, transfer: Transferable[]): void; addEventListener(t: 'message', cb: (e: MessageEvent<ProjectRequest>) => void): void };
/** 復元した絵は 10 アニメの絵より大きい（3,600 万画素・1 辺 16,384 まで）。 */
const LIMIT = { side: 32_768, pixels: 100_000_000 };
const handler = createProjectHandler({
  png: { encode: (img) => encodePng(img, streamDeflate), decode: (b) => decodePng(b, streamInflate, LIMIT) },
  zlib: { deflate: streamDeflate, inflate: streamInflate },
  post: (m, transfer) => scope.postMessage(m, transfer ?? []),
});
scope.addEventListener('message', (e) => { void handler.handle(e.data); });
