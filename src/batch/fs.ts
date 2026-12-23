// 一括の入出力のファイル操作（フォルダへ書く保存先・入力のフォルダ読み）。契約 §2（T7-UI の持ち場）。
// **利用者のファイルを消す・上書きする処理は書かない。** 同じ名前があれば「名前 (2)」にする。
// ブラウザの API（File System Access・webkitGetAsEntry）に依る所は、構造だけの型にして偽物で試験できるようにしてある。
import { BatchError } from './types.ts';
import type { BatchSink } from './types.ts';
import { cleanPath, isSupportedName, uniquePath } from './files.ts';
import type { PickedFile } from './ui-model.ts';

// ---- 書く ----------------------------------------------------------------------------------

export interface WritableLike {
  write(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}
export interface FileHandleLike {
  readonly name?: string;
  /** 今の大きさを見る（書けずに残った 0 バイトの物か確かめる）・中身を読み直す。 */
  getFile?(): Promise<{ readonly size: number; arrayBuffer?(): Promise<ArrayBuffer> }>;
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
/** ブラウザの英語の理由を、次にやることの分かる文にする。 */
const FS_REASON: Record<string, string> = {
  NotAllowedError: '保存先へ書く許可がありません。保存先を選び直してください',
  NotFoundError: 'フォルダかファイルが見つかりません（移したか消したようです）',
  NotReadableError: 'ファイルが変わったか、ほかのアプリが使っています。入れ直してください',
  QuotaExceededError: '空きがありません',
  NoModificationAllowedError: 'ほかのアプリが使っています',
};
export const errText = (e: unknown): string => FS_REASON[errName(e)] ?? (e instanceof Error && e.message ? e.message : String(e));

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
 * 書けなければ BatchError('write_failed')。そのとき残る 0 バイトの名前は覚えておき、同じ path をもう一度書くときに使う（消さない・「(2)」にしない）。
 */
export function createFolderSink(root: DirHandleLike): BatchSink & { readonly count: number; readonly folderName: string } {
  const used = new Set<string>();
  const dirs = new Map<string, DirHandleLike>([['', root]]);
  /** 作ったが書けなかった名前（頼まれた path の小文字 → 実際の path）。 */
  const unfinished = new Map<string, string>();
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

  async function put(cand: string, dir: DirHandleLike, file: string, clean: string, data: Uint8Array): Promise<string> {
    const fh = await dir.getFileHandle(file, { create: true });
    unfinished.set(clean.toLowerCase(), cand);
    const w = await fh.createWritable();
    try {
      await w.write(data);
      await w.close();
    } catch (e) {
      try { await w.abort?.(); } catch { /* 後始末の失敗は無視 */ }
      throw e;
    }
    unfinished.delete(clean.toLowerCase());
    bytes += data.length;
    count++;
    return cand;
  }

  /** 前に書けなかった名前が、まだ自分の作った 0 バイトのままなら、そこへ書く。 */
  async function retry(clean: string, data: Uint8Array): Promise<string | null> {
    const cand = unfinished.get(clean.toLowerCase());
    if (cand === undefined) return null;
    const parts = cand.split('/');
    const file = parts.pop() as string;
    const dir = await dirFor(parts);
    if (await exists(dir, file)) {
      const f = await (await dir.getFileHandle(file)).getFile?.();
      if (!f || f.size > 0) { unfinished.delete(clean.toLowerCase()); return null; } // 中身がある（ほかで書かれた）物は触らない
    }
    return put(cand, dir, file, clean, data);
  }

  return {
    async write(path, data) {
      const clean = cleanPath(path);
      try {
        const again = await retry(clean, data);
        if (again !== null) return again;
        for (let guard = 0; guard < 10_000; guard++) {
          const cand = uniquePath(used, clean);
          const parts = cand.split('/');
          const file = parts.pop() as string;
          const dir = await dirFor(parts);
          if (await exists(dir, file)) continue; // 前からある物は触らない
          return await put(cand, dir, file, clean, data);
        }
        throw new Error('空いている名前が見つかりません');
      } catch (e) {
        if (e instanceof BatchError) throw e;
        throw new BatchError('write_failed', `書き込めませんでした: ${errText(e)}`);
      }
    },
    async read(path) {
      try {
        // 覚えてあるフォルダ（dirs）は使わず、根から辿り直す。消された後に作り直さないよう create は付けない。
        const parts = path.split('/');
        const file = parts.pop() as string;
        let dir = root;
        for (const p of parts) dir = await dir.getDirectoryHandle(p);
        const f = await (await dir.getFileHandle(file)).getFile?.();
        if (!f?.arrayBuffer) throw new Error('このブラウザでは読めません');
        return new Uint8Array(await f.arrayBuffer());
      } catch (e) {
        const gone = errName(e) === 'NotFoundError' || errName(e) === 'TypeMismatchError';
        throw new BatchError('read_failed', gone ? 'ファイルが見つかりません（移したか消したようです）' : `読めませんでした: ${errText(e)}`);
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

/** 1 回に集める上限（フォルダをまるごと落としたときの暴走止め）。対応している形式だけ数える（.clip などに埋もれて画像が落ちないように）。 */
export const COLLECT_MAX_FILES = 5000;
/** 対応していない物も入れた、見て回る上限。 */
export const COLLECT_MAX_SEEN = 50_000;
const MAX_DEPTH = 24;

/** 集めた物。truncated = 上限で止めた（まだ見ていない物がある）。 */
export type PickedList = PickedFile[] & { truncated?: boolean };
const usable = new WeakMap<PickedList, number>();
/** 1 つ足す前に呼ぶ。上限なら印を付けて true。 */
function full(out: PickedList): boolean {
  if ((usable.get(out) ?? 0) < COLLECT_MAX_FILES && out.length < COLLECT_MAX_SEEN) return false;
  out.truncated = true;
  return true;
}
function keep(out: PickedList, f: PickedFile): void {
  out.push(f);
  if (isSupportedName(f.name)) usable.set(out, (usable.get(out) ?? 0) + 1);
}

const fileToPicked = (file: File, path: string): PickedFile => ({
  path,
  name: file.name,
  bytes: file.size,
  read: async () => new Uint8Array(await file.arrayBuffer()),
});

/** <input type="file"> の FileList（webkitdirectory なら webkitRelativePath を使う）。 */
export function filesFromList(list: ArrayLike<File>): PickedList {
  const out: PickedList = [];
  for (let i = 0; i < list.length && !full(out); i++) {
    const f = list[i];
    const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath;
    keep(out, fileToPicked(f, rel ? rel : f.name));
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
export async function filesFromDirectoryHandle(dir: ReadDirHandleLike, prefix: string = dir.name, depth = 0, out: PickedList = []): Promise<PickedList> {
  if (depth > MAX_DEPTH) return out;
  for await (const [, h] of dir.entries()) {
    if (full(out)) break;
    const path = prefix ? `${prefix}/${h.name}` : h.name;
    if (h.kind === 'directory') await filesFromDirectoryHandle(h, path, depth + 1, out);
    else {
      const file = await h.getFile();
      keep(out, fileToPicked(file, path));
    }
  }
  return out;
}

/** 入力のフォルダを選ぶ（読むだけ）。やめたら null。使えないブラウザでは undefined（呼び出し側が <input webkitdirectory> を使う）。 */
export async function pickReadFolder(): Promise<PickedList | null | undefined> {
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

async function walkEntry(e: EntryLike, out: PickedList, depth: number): Promise<void> {
  if (depth > MAX_DEPTH || full(out)) return;
  if (e.isFile && e.file) {
    const file = await new Promise<File | null>((res) => e.file!((f) => res(f), () => res(null)));
    if (file) keep(out, fileToPicked(file, e.fullPath.replace(/^\/+/, '') || file.name));
    return;
  }
  if (e.isDirectory && e.createReader) {
    const reader = e.createReader();
    for (;;) {
      const batch = await new Promise<EntryLike[]>((res) => reader.readEntries((b) => res(b), () => res([])));
      if (batch.length === 0) break;
      for (const c of batch) await walkEntry(c, out, depth + 1);
      if (out.truncated) break;
    }
  }
}

/**
 * 落とされた物（ファイル・フォルダ）を集める。**dataTransfer は、イベントの中で同期的に entry を取り出してから** 非同期に歩く
 * （await の後では items が空になる）。この関数は呼ばれた時点で同期に取り出す。
 */
export function filesFromDataTransfer(dt: DataTransfer): Promise<PickedList> {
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
    const out: PickedList = [];
    for (const e of entries) await walkEntry(e, out, 0);
    for (const f of loose) if (!full(out)) keep(out, fileToPicked(f, f.name));
    return out;
  })();
}
