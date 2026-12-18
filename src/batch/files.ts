// 入力ファイルの判定・出力の名前・数の書き方（DOM に依らない）。契約 §5.4。
import type { BatchSummary } from './types.ts';

export const INPUT_EXTENSIONS: readonly string[] = ['png', 'jpg', 'jpeg', 'webp', 'psd'];

const baseOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
/** 拡張子（小文字・ドット無し）。名前の頭のドットだけのときは ''。 */
function extOf(name: string): string {
  const b = baseOf(name.replace(/\\/g, '/'));
  const dot = b.lastIndexOf('.');
  return dot > 0 ? b.slice(dot + 1).toLowerCase() : '';
}

export function isSupportedName(name: string): boolean {
  return INPUT_EXTENSIONS.includes(extOf(name));
}

/** 保存先での相対パスにする（区切りは /・先頭の / と「.」「..」の段は除く）。 */
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
export const NAME_MAX = 200;

/** 1 つの名前を Windows で使える形にする: 末尾の「.」と空白を落とす・予約名は頭に「_」・200 文字まで（拡張子は残す）。 */
function cleanName(n: string): string {
  let s = n.replace(/[. ]+$/, '');
  if (s === '') s = '_';
  if (RESERVED.test(s.split('.')[0])) s = `_${s}`;
  if (s.length > NAME_MAX) {
    const dot = s.lastIndexOf('.');
    const ext = dot > 0 && s.length - dot <= 16 ? s.slice(dot) : '';
    s = s.slice(0, NAME_MAX - ext.length) + ext;
  }
  return s;
}

export function cleanPath(path: string): string {
  // eslint-disable-next-line no-control-regex
  const bad = /[:*?"<>|\u0000-\u001f]/g; // ドライブ名の「:」・Windows で使えない字・制御文字は _ にする
  const parts = path.replace(/\\/g, '/').split('/').filter((p) => p !== '' && p !== '.' && p !== '..').map((p) => cleanName(p.replace(bad, '_')));
  return parts.join('/') || 'file';
}

/** '<path の拡張子を除いた部分><suffix>.<ext>'。フォルダの相対パスは保つ。 */
export function outputPath(itemPath: string, suffix: string, ext: string): string {
  const p = cleanPath(itemPath);
  const slash = p.lastIndexOf('/');
  const dot = p.lastIndexOf('.');
  const stem = dot > slash + 1 ? p.slice(0, dot) : p;
  return cleanPath(`${stem}${suffix}.${ext}`);
}

/** 使用済みの中になければそのまま、あれば 'a (2).png'・'a (3).png'。大文字小文字は同じとみなす。used には小文字で入れる。 */
export function uniquePath(used: Set<string>, path: string): string {
  const slash = path.lastIndexOf('/');
  const dot = path.lastIndexOf('.');
  const stem = dot > slash + 1 ? path.slice(0, dot) : path;
  const ext = dot > slash + 1 ? path.slice(dot) : '';
  let cand = path;
  for (let i = 2; used.has(cand.toLowerCase()); i++) cand = `${stem} (${i})${ext}`;
  used.add(cand.toLowerCase());
  return cand;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${Math.max(0, Math.round(n))} B`;
  const f = (v: number) => (v >= 10 ? String(Math.round(v)) : v.toFixed(1));
  if (n < 1024 * 1024) return `${f(n / 1024)} KB`;
  if (n < 1024 ** 3) return `${f(n / 1024 ** 2)} MB`;
  return `${f(n / 1024 ** 3)} GB`;
}

/** 「3.2 秒」「2 分 14 秒」。 */
export function formatDuration(ms: number): string {
  const sec = Math.max(0, ms) / 1000;
  if (sec < 59.95) return `${sec.toFixed(1)} 秒`;
  const total = Math.round(sec);
  return `${Math.floor(total / 60)} 分 ${total % 60} 秒`;
}

/** 「12 枚中 10 枚が完了・失敗 1・省いた 1（34 ファイル・128 MB・2 分 14 秒）」。0 の項目は出さない。 */
export function summaryText(s: BatchSummary): string {
  const parts = [`${s.total} 枚中 ${s.done} 枚が完了`];
  if (s.failed) parts.push(`失敗 ${s.failed}`);
  if (s.skipped) parts.push(`省いた ${s.skipped}`);
  if (s.cancelled) parts.push(`中止 ${s.cancelled}`);
  if (s.waiting) parts.push(`待ち ${s.waiting}`);
  return `${parts.join('・')}（${s.files} ファイル・${formatBytes(s.bytes)}・${formatDuration(s.ms)}）`;
}
