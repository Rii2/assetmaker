// 10 アニメの worker（契約 p9 §6）。今は仮の物（何を頼まれても「準備中」と返す）。WORKER が本物に差し替える。
import type { RigReply, RigRequest } from './types.ts';

const post = (m: RigReply): void => (self as unknown as { postMessage(m: RigReply): void }).postMessage(m);
self.addEventListener('message', (e: MessageEvent<RigRequest>) => {
  if (e.data.type === 'cancel') return;
  post({ id: e.data.id, type: 'error', code: 'internal', message: '準備中です' });
});
