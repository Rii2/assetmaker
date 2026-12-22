// 一括の保存先（ZIP にためる物）。フォルダへ書く物は画面側（fs.ts）。契約 §5.4。
import { zipStore } from '../util/zip.ts';
import { BATCH_ZIP_MAX_BYTES, BatchError } from './types.ts';
import type { BatchSink } from './types.ts';
import { cleanPath, formatBytes, uniquePath } from './files.ts';

export function createZipSink(maxBytes: number = BATCH_ZIP_MAX_BYTES): BatchSink & { finish(): Uint8Array; readonly count: number } {
  const files: { name: string; data: Uint8Array }[] = [];
  const used = new Set<string>();
  let bytes = 0;
  return {
    async write(path, data) {
      if (bytes + data.length > maxBytes) {
        throw new BatchError('zip_full', `ZIP の上限（${formatBytes(maxBytes)}）を超えます。フォルダへの保存を使ってください`);
      }
      const name = uniquePath(used, cleanPath(path));
      files.push({ name, data });
      bytes += data.length;
      return name;
    },
    /** 保存前の ZIP は中身を手元に持っているので、そのまま返す。 */
    async read(path) {
      const f = files.find((x) => x.name === path);
      if (!f) throw new BatchError('read_failed', 'ファイルが見つかりません');
      return f.data;
    },
    get bytes() { return bytes; },
    get count() { return files.length; },
    finish: () => zipStore(files),
  };
}
