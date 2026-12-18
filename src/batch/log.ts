// 実行の記録（DOM に依らない）。契約 §5.4。
import type { LogLine } from './types.ts';

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** '12:03:44 a.png 復元 2× 3.2 秒'（時刻はこの端末の時刻。全体の行は名前なし）。 */
export function formatLogLine(l: LogLine): string {
  const d = new Date(l.at);
  const t = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  return l.item ? `${t} ${l.item} ${l.text}` : `${t} ${l.text}`;
}

/** UTF-8（BOM 付き）・CRLF。メモ帳でも文字化けしない。 */
export function logToText(lines: readonly LogLine[]): Uint8Array {
  const body = new TextEncoder().encode(lines.map((l) => formatLogLine(l) + '\r\n').join(''));
  const out = new Uint8Array(3 + body.length);
  out.set([0xef, 0xbb, 0xbf], 0);
  out.set(body, 3);
  return out;
}
