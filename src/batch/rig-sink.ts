// 「キャラクター」の一括の保存先。1 つの仕事を 1 つのフォルダに書く。契約は docs/assetmaker/game-contract.md §5。
// **利用者のファイルを消す・上書きする処理は書かない。** 同じ名前のフォルダがあれば「web (2)」にする（JSON が絵を名前で指すので、ファイルごとには名前を変えない）。
import { createFolderSink, errText } from './fs.ts';
import type { DirHandleLike } from './fs.ts';
import { cleanPath, formatBytes, uniquePath } from './files.ts';
import { BATCH_ZIP_MAX_BYTES, BatchError } from './types.ts';
import { zipStore } from '../util/zip.ts';

export interface OutFile { name: string; data: Uint8Array }
/** 書き終えた印。フォルダの中に、最後に書く。 */
export interface DoneMark { format: 'assetmaker-done'; version: 1; key: string; motions: number; skins: number; files: { name: string; bytes: number }[] }
export const MARK_NAME = 'assetmaker-done.json';

export interface UnitSink {
  readonly kind: 'folder' | 'zip';
  readonly bytes: number;
  readonly count: number;
  /** 前の回に同じ中身で書き終えたフォルダ（全部のファイルが同じ大きさで残っている物）。無ければ null。 */
  find(dir: string, key: string): Promise<{ dir: string; mark: DoneMark } | null>;
  /** 1 つの仕事の全部のファイルを書く。戻り値は実際のフォルダ。途中で失敗しても、印が無いので済みとは扱わない。 */
  write(dir: string, files: readonly OutFile[], mark: Omit<DoneMark, 'format' | 'version' | 'files'>): Promise<string>;
  /** まだ保存していない ZIP から、その 1 件を外す（キャラクターを外した・入れ替えたとき）。フォルダの物は消さない。 */
  drop?(dir: string): void;
}

const nameOf = (e: unknown): string => (e && typeof e === 'object' && 'name' in e ? String((e as { name: unknown }).name) : '');
const markOf = (files: readonly OutFile[], m: Omit<DoneMark, 'format' | 'version' | 'files'>): DoneMark =>
  ({ format: 'assetmaker-done', version: 1, ...m, files: files.map((f) => ({ name: f.name, bytes: f.data.length })) });
/** 「web」「web (2)」「web (3)」…。 */
const nth = (dir: string, i: number): string => (i < 2 ? dir : `${dir} (${i})`);
const LIMIT = 500;

function readMark(text: string): DoneMark | null {
  try {
    const m = JSON.parse(text) as DoneMark;
    return m && m.format === 'assetmaker-done' && m.version === 1 && typeof m.key === 'string' && Array.isArray(m.files) && m.files.length > 0
      && m.files.every((f) => f && typeof f.name === 'string' && typeof f.bytes === 'number') ? m : null;
  } catch { return null; }
}

export function createUnitFolder(root: DirHandleLike): UnitSink {
  const out = createFolderSink(root);
  /** そのフォルダ（無ければ null）。作らない。同じ名前のファイルなら 'file'。 */
  async function open(path: string): Promise<DirHandleLike | 'file' | null> {
    let d = root;
    for (const p of path.split('/')) {
      try { d = await d.getDirectoryHandle(p); } catch (e) {
        if (nameOf(e) === 'NotFoundError') return null;
        if (nameOf(e) === 'TypeMismatchError') return 'file';
        throw e;
      }
    }
    return d;
  }
  /** 名前は「あかり/head.png」のように、下のフォルダを含むことがある。 */
  const size = async (dir: DirHandleLike, name: string): Promise<number | null> => {
    try {
      const parts = name.split('/'), file = parts.pop() as string;
      let d = dir;
      for (const p of parts) d = await d.getDirectoryHandle(p);
      return (await (await d.getFileHandle(file)).getFile?.())?.size ?? null;
    } catch { return null; }
  };
  async function lookFor(base: string, key: string): Promise<{ dir: string; mark: DoneMark } | null> {
    for (let i = 1; i < LIMIT; i++) {
      const path = nth(base, i);
      const d = await open(path);
      if (d === null) return null;
      if (d === 'file') continue;
      let mark: DoneMark | null = null;
      try {
        const f = await (await d.getFileHandle(MARK_NAME)).getFile?.();
        if (f?.arrayBuffer && f.size < 1_000_000) mark = readMark(new TextDecoder().decode(await f.arrayBuffer()));
      } catch { /* 印が無い */ }
      if (!mark || mark.key !== key) continue;
      let whole = true;
      for (const f of mark.files) if ((await size(d, f.name)) !== f.bytes) { whole = false; break; }
      if (whole) return { dir: path, mark };
    }
    return null;
  }
  return {
    kind: 'folder',
    get bytes() { return out.bytes; },
    get count() { return out.count; },
    async find(dir, key) {
      const base = cleanPath(dir);
      try { return await lookFor(base, key); } catch (e) { throw new BatchError('write_failed', `保存先を見られませんでした: ${errText(e)}`); }
    },
    async write(dir, files, m) {
      const base = cleanPath(dir);
      try {
        for (let i = 1; i < LIMIT; i++) {
          const path = nth(base, i);
          if ((await open(path)) !== null) continue; // 前からあるフォルダには書き足さない
          for (const f of files) {
            const at = await out.write(`${path}/${f.name}`, f.data);
            if (at !== `${path}/${f.name}`) throw new BatchError('bad_name', `「${f.name}」は、この保存先では使えない名前です`);
          }
          await out.write(`${path}/${MARK_NAME}`, new TextEncoder().encode(JSON.stringify(markOf(files, m), null, 1)));
          return path;
        }
        throw new Error('空いている名前が見つかりません');
      } catch (e) {
        if (e instanceof BatchError) throw e;
        throw new BatchError('write_failed', `書き込めませんでした: ${errText(e)}`);
      }
    },
  };
}

/** 最後に 1 つの ZIP で保存する。入り切らない仕事は、1 つも書かずに断る（半端なフォルダを残さない）。 */
export function createUnitZip(maxBytes: number = BATCH_ZIP_MAX_BYTES): UnitSink & { finish(extra?: readonly OutFile[]): Uint8Array } {
  let all: OutFile[] = [];
  const used = new Set<string>();
  let bytes = 0;
  return {
    kind: 'zip',
    get bytes() { return bytes; },
    get count() { return all.length; },
    find: async () => null,
    async write(dir, files) {
      const n = files.reduce((s, f) => s + f.data.length, 0);
      if (bytes + n > maxBytes) throw new BatchError('zip_full', `ZIP の上限（${formatBytes(maxBytes)}）を超えます。フォルダへの保存を使ってください`);
      const path = uniquePath(used, cleanPath(dir));
      for (const f of files) all.push({ name: `${path}/${f.name}`, data: f.data });
      bytes += n;
      return path;
    },
    drop(dir) {
      const keep = all.filter((f) => !f.name.startsWith(`${dir}/`));
      bytes -= all.reduce((n, f) => n + f.data.length, 0) - keep.reduce((n, f) => n + f.data.length, 0);
      all = keep;
      used.delete(dir.toLowerCase());
    },
    finish: (extra = []) => zipStore([...all, ...extra]),
  };
}
