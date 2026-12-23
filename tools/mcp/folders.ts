// ファイルの出し入れの決まり: 始めるときに決めたフォルダの中だけ。前からあるファイルは消さない・上書きしない。docs/assetmaker/mcp-contract.md §2。
import { existsSync, realpathSync, statSync } from 'node:fs';
import { mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { DirHandleLike, FileHandleLike } from '../../src/batch/fs.ts';
import type { PickedFile } from '../../src/batch/ui-model.ts';

export class FolderError extends Error {}
export const OUT_NAME = 'アセメ書き出し';
const inside = (root: string, p: string): boolean => { const r = relative(root, p); return r === '' || (r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r)); };
/** Windows では「絵.png:名前」と書くと、前からあるファイルに中身を足せてしまう。「:」の入った名前は使わせない（始めの「C:」は別）。 */
export const hasStream = (p: string, windows = process.platform === 'win32'): boolean => windows && p.replace(/^(\\\\\?\\)?[A-Za-z]:/, '').includes(':');
const domErr = (name: string, message: string): Error => Object.assign(new Error(message), { name });

export interface Folders {
  readonly roots: readonly string[];
  /** 文字のパス → 本当の場所。決めたフォルダの外（リンクで外へ出る物も）なら断る。まだ無い場所は、ある所までたどって確かめる。 */
  place(path: string): Promise<string>;
  /** フォルダの中を集める（下のフォルダも）。リンク・隠しフォルダ・前の書き出しは見ない。 */
  list(folder: string, ok: (name: string) => boolean, max: number): Promise<{ files: PickedFile[]; more: boolean }>;
  file(path: string): Promise<PickedFile>;
  /** 書き込む先（一括の画面の「フォルダへ保存」と同じ口）。 */
  writable(folder: string): Promise<DirHandleLike>;
}

export function createFolders(given: readonly string[]): Folders {
  if (!given.length) throw new FolderError('使ってよいフォルダを --folder で 1 つ以上決めてください');
  const roots = given.map((g) => {
    const p = resolve(g);
    if (!existsSync(p) || !statSync(p).isDirectory()) throw new FolderError(`フォルダがありません: ${g}`);
    return realpathSync.native(p);
  });
  const where = (): string => roots.join('、');
  async function place(path: string): Promise<string> {
    if (typeof path !== 'string' || path.trim() === '' || path.includes('\0')) throw new FolderError('場所を書いてください');
    if (hasStream(path)) throw new FolderError(`使えない名前です: ${path}`);
    const want = isAbsolute(path) ? resolve(path) : resolve(roots[0], path);
    let at = want; const rest: string[] = [];
    for (;;) {
      try { at = await realpath(at); break; } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new FolderError(`見られません: ${path}`);
        const up = dirname(at); if (up === at) throw new FolderError(`見られません: ${path}`);
        rest.unshift(basename(at)); at = up;
      }
    }
    const real = join(at, ...rest);
    if (!roots.some((r) => inside(r, real))) throw new FolderError(`決めたフォルダの外なので、触れません: ${path}（使えるのは ${where()} の中だけです）`);
    return real;
  }
  const read = (real: string) => async (): Promise<Uint8Array> => new Uint8Array(await readFile(await place(real)));
  async function file(path: string): Promise<PickedFile> {
    const real = await place(path); const s = await stat(real).catch(() => null);
    if (!s?.isFile()) throw new FolderError(`ファイルがありません: ${path}`);
    return { path: basename(real), name: basename(real), bytes: s.size, read: read(real) };
  }
  async function list(folder: string, ok: (n: string) => boolean, max: number): Promise<{ files: PickedFile[]; more: boolean }> {
    const top = await place(folder); const files: PickedFile[] = []; let more = false;
    const walk = async (dir: string, prefix: string, depth: number): Promise<void> => {
      const all = (await readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1));
      for (const e of all) {
        if (more) return;
        if (e.isSymbolicLink() || e.name.startsWith('.')) continue;
        const p = join(dir, e.name); const path = prefix ? `${prefix}/${e.name}` : e.name;
        if (e.isDirectory()) { if (depth < 24 && e.name !== 'node_modules' && !e.name.startsWith(OUT_NAME)) await walk(p, path, depth + 1); } else if (e.isFile() && ok(e.name)) {
          if (files.length >= max) { more = true; return; }
          files.push({ path, name: e.name, bytes: (await stat(p)).size, read: read(p) });
        }
      }
    };
    await walk(top, '', 0);
    return { files, more };
  }
  function handle(dir: string): DirHandleLike {
    const child = (name: string): string => { if (!name || name === '.' || name === '..' || /[\\/]/.test(name) || hasStream(`x${name}`)) throw new FolderError(`使えない名前です: ${name}`); return join(dir, name); };
    return {
      name: basename(dir),
      async getDirectoryHandle(name, o) {
        const p = child(name); const s = await stat(p).catch(() => null);
        if (s && !s.isDirectory()) throw domErr('TypeMismatchError', 'ファイルがあります');
        if (!s) { if (!o?.create) throw domErr('NotFoundError', 'ありません'); await mkdir(p); }
        return handle(await place(p));
      },
      async getFileHandle(name, o): Promise<FileHandleLike> {
        const p = child(name); const s = await stat(p).catch(() => null);
        if (s?.isDirectory()) throw domErr('TypeMismatchError', 'フォルダがあります');
        if (!s && !o?.create) throw domErr('NotFoundError', 'ありません');
        return {
          name,
          async getFile() { const now = await stat(p); return { size: now.size, arrayBuffer: async () => { const b = await readFile(p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; } }; },
          async createWritable() {
            const parts: Uint8Array[] = [];
            // wx = 新しく作るときだけ書く。間にほかの物ができていても、上書きしない
            return { async write(d) { parts.push(d); }, async close() { await place(dir); await writeFile(p, Buffer.concat(parts), { flag: 'wx' }); } };
          },
        };
      },
    };
  }
  return {
    roots, place, list, file,
    async writable(folder) {
      const p = await place(folder); await mkdir(p, { recursive: true });
      return handle(await place(p));
    },
  };
}
