// 一括の入出力のファイル操作（フォルダへ書く保存先・入力のフォルダ読み）。契約 §2（T7-UI の持ち場）。
// **利用者のファイルを消す・上書きする処理は書かない。** 同じ名前があれば「名前 (2)」にする。
// ブラウザの API（File System Access・webkitGetAsEntry）に依る所は、構造だけの型にして偽物で試験できるようにしてある。
import { BatchError } from './types.ts';
import type { BatchSink } from './types.ts';
import { cleanPath, uniquePath } from './files.ts';
import type { PickedFile } from './ui-model.ts';

// ---- 書く ----------------------------------------------------------------------------------

export interface WritableLike {
  write(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}
export interface FileHandleLike {
  readonly name?: string;
  createWritable(): Promise<WritableLike>;
}
export interface DirHandleLike {
  readonly name: string;
  getDirectoryHandle(name: string, opts?: { create?: boolean }): Promise<DirHandleLike>;
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<FileHandleLike>;
}

/** このブラウザで、フォルダへ書けるか（showDirectoryPicker がある）。 */
export function canWriteFolder(): boolean {
  return typeof (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';
}

const errName = (e: unknown): string => (e && typeof e === 'object' && 'name' in e ? String((e as { name: unknown }).name) : '');
const errText = (e: unknown): string => (e instanceof Error && e.message ? e.message : String(e));

/** その名前のファイル（または同じ名前のフォルダ）が既にあるか。見つからないだけが「ない」。 */
async function exists(dir: DirHandleLike, name: string): Promise<boolean> {
  try {
    await dir.getFileHandle(name);
    return true;
  } catch (e) {
    const n = errName(e);
    if (n === 'NotFoundError') return false;
    if (n === 'TypeMismatchError') return true; // 同じ名前のフォルダがある
    throw e;
  }
}

/**
 * フォルダへ 1 つずつ書く保存先。path の「/」の下のフォルダは作る。
 * 同じ名前が（このフォルダに前からあっても・今回もう書いても）あれば「名前 (2)」にして、実際に使った path を返す。
 * 書けなければ BatchError('write_failed')。
 */
export function createFolderSink(root: DirHandleLike): BatchSink & { readonly count: number; readonly folderName: string } {
  const used = new Set<string>();
  const dirs = new Map<string, DirHandleLike>([['', root]]);
  let bytes = 0;
  let count = 0;

  async function dirFor(parts: string[]): Promise<DirHandleLike> {
    let key = '';
    let dir = root;
    for (const p of parts) {
      key = key ? `${key}/${p}` : p;
      const known = dirs.get(key);
      if (known) { dir = known; continue; }
      dir = await dir.getDirectoryHandle(p, { create: true });
      dirs.set(key, dir);
    }
    return dir;
  }

  return {
    async write(path, data) {
      const clean = cleanPath(path);
      try {
        for (let guard = 0; guard < 10_000; guard++) {
          const cand = uniquePath(used, clean);
          const parts = cand.split('/');
          const file = parts.pop() as string;
          const dir = await dirFor(parts);
          if (await exists(dir, file)) continue; // 前からある物は触らない
          const fh = await dir.getFileHandle(file, { create: true });
          const w = await fh.createWritable();
          try {
            await w.write(data);
            await w.close();
          } catch (e) {
            try { await w.abort?.(); } catch { /* 後始末の失敗は無視 */ }
            throw e;
          }
          bytes += data.length;
          count++;
          return cand;
        }
        throw new Error('空いている名前が見つかりません');
      } catch (e) {
        if (e instanceof BatchError) throw e;
        throw new BatchError('write_failed', `書き込めませんでした: ${errText(e)}`);
      }
    },
    get bytes() { return bytes; },
    get count() { return count; },
    get folderName() { return root.name; },
  };
}

/** 保存先のフォルダを選ぶ（読み書き）。やめたら null。 */
export async function pickWriteFolder(): Promise<DirHandleLike | null> {
  const f = (globalThis as { showDirectoryPicker?: (o: { mode: string; id?: string }) => Promise<DirHandleLike> }).showDirectoryPicker;
  if (!f) return null;
  try {
    return await f({ mode: 'readwrite', id: 'assetmaker-batch-out' });
  } catch (e) {
    if (errName(e) === 'AbortError') return null;
    throw e;
  }
}

// ---- 読む ----------------------------------------------------------------------------------

/** 1 回に集める上限（フォルダをまるごと落としたときの暴走止め）。 */
export const COLLECT_MAX_FILES = 5000;
const MAX_DEPTH = 24;

const fileToPicked = (file: File, path: string): PickedFile => ({
  path,
  name: file.name,
  bytes: file.size,
  read: async () => new Uint8Array(await file.arrayBuffer()),
});

/** <input type="file"> の FileList（webkitdirectory なら webkitRelativePath を使う）。 */
export function filesFromList(list: ArrayLike<File>): PickedFile[] {
  const out: PickedFile[] = [];
  for (let i = 0; i < list.length && out.length < COLLECT_MAX_FILES; i++) {
    const f = list[i];
    const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath;
    out.push(fileToPicked(f, rel ? rel : f.name));
  }
  return out;
}

// ---- フォルダのハンドル（showDirectoryPicker・getAsFileSystemHandle） ----

export interface ReadFileHandleLike { readonly kind: 'file'; readonly name: string; getFile(): Promise<File> }
export interface ReadDirHandleLike {
  readonly kind: 'directory';
  readonly name: string;
  entries(): AsyncIterable<[string, ReadFileHandleLike | ReadDirHandleLike]>;
}

/** フォルダのハンドルから、下のフォルダも含めて集める。相対パスは「<フォルダ名>/下のパス」。 */
export async function filesFromDirectoryHandle(dir: ReadDirHandleLike, prefix: string = dir.name, depth = 0, out: PickedFile[] = []): Promise<PickedFile[]> {
  if (depth > MAX_DEPTH) return out;
  for await (const [, h] of dir.entries()) {
    if (out.length >= COLLECT_MAX_FILES) break;
    const path = prefix ? `${prefix}/${h.name}` : h.name;
    if (h.kind === 'directory') await filesFromDirectoryHandle(h, path, depth + 1, out);
    else {
      const file = await h.getFile();
      out.push(fileToPicked(file, path));
    }
  }
  return out;
}

/** 入力のフォルダを選ぶ（読むだけ）。やめたら null。使えないブラウザでは undefined（呼び出し側が <input webkitdirectory> を使う）。 */
export async function pickReadFolder(): Promise<PickedFile[] | null | undefined> {
  const f = (globalThis as { showDirectoryPicker?: (o: { mode: string; id?: string }) => Promise<ReadDirHandleLike> }).showDirectoryPicker;
  if (!f) return undefined;
  let dir: ReadDirHandleLike;
  try {
    dir = await f({ mode: 'read', id: 'assetmaker-batch-in' });
  } catch (e) {
    if (errName(e) === 'AbortError') return null;
    throw e;
  }
  return filesFromDirectoryHandle(dir);
}

// ---- 落とされた物（webkitGetAsEntry） ----

interface EntryLike {
  readonly isFile: boolean;
  readonly isDirectory: boolean;
  readonly name: string;
  readonly fullPath: string;
  file?(ok: (f: File) => void, err?: (e: unknown) => void): void;
  createReader?(): { readEntries(ok: (e: EntryLike[]) => void, err?: (e: unknown) => void): void };
}

async function walkEntry(e: EntryLike, out: PickedFile[], depth: number): Promise<void> {
  if (out.length >= COLLECT_MAX_FILES || depth > MAX_DEPTH) return;
  if (e.isFile && e.file) {
    const file = await new Promise<File | null>((res) => e.file!((f) => res(f), () => res(null)));
    if (file) out.push(fileToPicked(file, e.fullPath.replace(/^\/+/, '') || file.name));
    return;
  }
  if (e.isDirectory && e.createReader) {
    const reader = e.createReader();
    for (;;) {
      const batch = await new Promise<EntryLike[]>((res) => reader.readEntries((b) => res(b), () => res([])));
      if (batch.length === 0) break;
      for (const c of batch) await walkEntry(c, out, depth + 1);
      if (out.length >= COLLECT_MAX_FILES) break;
    }
  }
}

/**
 * 落とされた物（ファイル・フォルダ）を集める。**dataTransfer は、イベントの中で同期的に entry を取り出してから** 非同期に歩く
 * （await の後では items が空になる）。この関数は呼ばれた時点で同期に取り出す。
 */
export function filesFromDataTransfer(dt: DataTransfer): Promise<PickedFile[]> {
  const entries: EntryLike[] = [];
  const loose: File[] = [];
  const items = dt.items ? [...dt.items] : [];
  for (const it of items) {
    if (it.kind !== 'file') continue;
    const en = (it as DataTransferItem & { webkitGetAsEntry?: () => EntryLike | null }).webkitGetAsEntry?.() ?? null;
    if (en) entries.push(en);
    else { const f = it.getAsFile(); if (f) loose.push(f); }
  }
  if (entries.length === 0 && loose.length === 0 && dt.files?.length) loose.push(...dt.files);
  return (async () => {
    const out: PickedFile[] = [];
    for (const e of entries) await walkEntry(e, out, 0);
    for (const f of loose) if (out.length < COLLECT_MAX_FILES) out.push(fileToPicked(f, f.name));
    return out;
  })();
}
