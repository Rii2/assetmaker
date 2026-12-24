// レイヤーの画面で開けない PSD を、1 枚の絵として読む worker。大きな PSD は何十秒もかかるので、画面を止めない（待つ間に「アニメで開く」を押せる）。
import { decodeFile } from '../decode.ts';
import type { Decoded } from '../decode.ts';

export type FlatReply = { type: 'status'; text: string } | { type: 'ok'; decoded: Decoded } | { type: 'error'; message: string };

const scope = self as unknown as { postMessage(m: FlatReply, transfer?: Transferable[]): void; addEventListener(t: 'message', cb: (e: MessageEvent<File>) => void): void };
scope.addEventListener('message', (e) => {
  decodeFile(e.data, (text) => scope.postMessage({ type: 'status', text })).then(
    (decoded) => scope.postMessage({ type: 'ok', decoded }, [decoded.image.data.buffer as ArrayBuffer]),
    (err: unknown) => scope.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) }),
  );
});
